<!--
  TimelineView (entry, no props): the timeline of the current project filter with real chats.
  Pages for All projects and every project side by side; a horizontal swipe slides the next
  project in (neighbours are only rendered during the swipe). Scrolling fades the past, shows
  the "Done earlier" / "Now" jump buttons and the date pill, lights the rail, and pages in older
  chats near the top while keeping the view still.
-->
<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { nav, opening } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import { timeline, sectionsOf, byUrgency } from '../data/cards.svelte';
	import { loadOlder, reloadProjects } from '../data/source';
	import { pages, pageIndex, slideTo, swipe, type Page } from '../shell/pages.svelte';
	import TimelineList from './TimelineList.svelte';
	import NextStrip from './NextStrip.svelte';
	import { foldsAway } from './strip';
	import Rail from './Rail.svelte';
	import { closingOf } from './closing';
	import { forYouCards, nextCards, summaryOf } from './parts';
	import { starters } from '../first/starters.svelte';
	import { jumpToHeading, nowOffset, scrollToEl, topIn } from './jump';
	import { glideToNow } from './glide';
	import { holdOf, nowTop, restore, type Hold } from './hold';
	import { keepPlaces } from './keepPlaces';
	import { scrolled } from './scrolled.svelte';
	import { pending } from '../shell/urlState';
	import { input } from '../input/inputState.svelte';
	import { projectList } from '../data/projectList.svelte';
	import type { TimelineSections } from '../core/types';
	import './timeline.css';

	const lap = $derived(nav.device === 'laptop');
	const list = $derived(pages());
	const n = $derived(pageIndex(list));

	/** Someone reads further up than Now: the cards they passed keep their places. */
	let reading = $state(false);
	/** The past days as last shown. */
	let places: TimelineSections['past'] = [];
	const kept = (s: TimelineSections, keep: boolean): TimelineSections => (keep ? keepPlaces(s, places) : s);

	function sectionsFor(p: Page, keep = false): TimelineSections {
		if (p.id !== null) {
			const base = kept(sectionsOf(timeline.all.filter((c) => c.project?.id === p.id)), keep);
			return { ...base, next: nextCards().filter((c) => c.project?.id === p.id) };
		}
		const plans = { next: nextCards(), forYou: forYouCards(), starters: starters.list.length > 0 };
		if (summaryOf(nav.dayPart)) {
			// The summary stands in the place of the large card, which joins the running ones above it. A
			// chat that has just finished stays there as well until the person moves on.
			const { now, running, ...rest } = kept(timeline.sections, keep);
			return { ...rest, ...plans, running: now ? [...running, now].sort(byUrgency) : running };
		}
		return { ...kept(timeline.sections, keep), ...plans };
	}
	const current = $derived(sectionsFor(list[n], reading));
	$effect(() => {
		places = current.past;
	});
	/** The strip above the input stands on All projects only and makes room for typing and for a call. */
	const strip = $derived(list[n].id === null && !nav.typing && !nav.inCall && !input.plusOpen ? current.next : []);
	const closing = $derived(closingOf(current, list[n].id === null, nav.dayPart));
	const showNeighbours = $derived(swipe.dragging || swipe.animating);
	const visible = $derived(
		list
			.map((p, i) => ({ p, i }))
			.filter(({ i }) => i === n || (showNeighbours && Math.abs(i - n) === 1))
	);

	let sc: HTMLDivElement | undefined = $state();
	let pagesEl: HTMLDivElement | undefined = $state();

	// --- scroll effects (prototype `fxs`) ---
	let toPast = $state(false);
	let toNow = $state(false);
	let nowAbove = $state(false);
	let currentKey = $state<string | null>(null);
	let dateLabel = $state('');
	let dateOn = $state(false);
	let atTop = $state(false);
	let frame = 0;
	let dateTimer: ReturnType<typeof setTimeout> | null = null;

	const clamp = (v: number): number => Math.max(0, Math.min(1, v));

	/** Rounding of scroll positions; more than this is a move by the person. */
	const AT_NOW_PX = 4;
	/** The list rests at Now. Only the person changes this, not cards that grow or arrive, nor a view that gets lower or higher. */
	let atNow = true;
	/** Where the list stood when that was last looked at, and how high the view and its content were. */
	let stood = 0;
	let sizes = '';

	function measure(): void {
		if (!sc || !placed) return;
		const now = nowTop(sc, lap);
		const y = sc.scrollTop;
		// With other heights the browser moves the list by itself; nobody scrolled. The next step of a
		// person who does scroll comes with the same heights.
		const heights = `${sc.clientHeight}/${sc.scrollHeight}`;
		const moved = heights !== sizes;
		sizes = heights;
		const still = atNow && (Math.abs(y - stood) <= AT_NOW_PX || moved);
		if (!still || moved) stood = y;
		if (still) return;
		atNow = now !== null && Math.abs(y - now) <= AT_NOW_PX;
		reading = now !== null && y < now - AT_NOW_PX;
	}

	/** Puts a list that rests at Now back there. */
	function rest(scroller: HTMLElement): void {
		if (frame) measure();
		if (!atNow || stopGlide || pending.at || swipe.dragging) return;
		restore({ sc: scroller, atNow, marks: [] }, lap);
		stood = scroller.scrollTop;
	}

	function fx(): void {
		frame = 0;
		if (!sc) return;
		measure();
		const y = sc.scrollTop;
		const H = sc.clientHeight;
		const lastDay = sc.querySelector('.dg:last-of-type');
		const pb = lastDay ? topIn(sc, lastDay) + lastDay.getBoundingClientRect().height : 0;
		const nowH = sc.querySelector('h2.nowh');
		const nt = nowH ? topIn(sc, nowH) : 0;
		const hero = sc.querySelector('.nowx');
		const hb = hero ? topIn(sc, hero) + hero.getBoundingClientRect().height : nt + 60;
		sc.style.setProperty('--past', String(0.42 + 0.58 * clamp((pb - y - 60) / 260)));
		// Next comes forward while it scrolls into view (prototype `--n`).
		const nextH = sc.querySelector('h2[data-day="next"]');
		const nextIn = nextH ? clamp((y + H - topIn(sc, nextH) - 40) / 320) : 0;
		if (nextH) sc.style.setProperty('--n', nextIn.toFixed(3));
		scrolled.next = foldsAway(nextIn, sc.scrollHeight - H - y, scrolled.next);
		scrolled.far = nowH !== null && nt - y > 330;
		toPast = pb > 0 && nt - y > 250 && pb - y < 60;
		nowAbove = y > hb - 90;
		// With nothing under Now its place is the lower end: a list that rests there has nowhere to jump to.
		const below = !atNow && y + H < nt + 110;
		toNow = below || nowAbove;
		atTop = y < 8;
		let key: string | null = null;
		let label = '';
		for (const h of sc.querySelectorAll<HTMLElement>('[data-day]')) {
			if (topIn(sc, h) < y + 190) {
				key = h.dataset.day ?? null;
				label = h.dataset.label ?? '';
			} else break;
		}
		currentKey = key;
		if (key && key !== 'now' && key !== 'running' && below) {
			dateLabel = label;
			dateOn = true;
			if (dateTimer) clearTimeout(dateTimer);
			dateTimer = setTimeout(() => (dateOn = false), 900);
		}
		if (placed && y < 1200 && timeline.ready) void loadOlder({ auto: true });
	}
	function onScroll(): void {
		if (!frame) frame = requestAnimationFrame(fx);
	}

	// --- keep the view still when older chats are added above ---
	let hold: Hold | null = null;
	$effect.pre(() => {
		void current;
		if (!sc || !placed) return;
		if (frame) measure();
		hold = holdOf(sc, atNow);
	});
	$effect(() => {
		void current;
		if (sc && placed && pending.at) {
			void placeAtNow();
			return;
		}
		const was = hold;
		hold = null;
		if (!sc || stopGlide || was?.sc !== sc) return;
		restore(was, lap);
		if (was.atNow) stood = sc.scrollTop;
		onScroll();
	});

	// Heights also change without a new list: a row turns out taller once it is drawn, the page's font
	// arrives, the keyboard takes a part of the view. A list that rests at Now is put back there before the
	// person sees it. Under an opened card the view keeps its place.
	$effect(() => {
		const inner = sc?.firstElementChild;
		if (!sc || !inner || !placed) return;
		const scroller = sc;
		const content = new ResizeObserver(() => rest(scroller));
		content.observe(inner);
		const view = new ResizeObserver(() => {
			if (nav.open) return;
			rest(scroller);
			onScroll();
		});
		view.observe(scroller);
		return () => {
			content.disconnect();
			view.disconnect();
		};
	});

	/**
	 * The top bar leaves while something is open. The covered list keeps the room the bar had: growing would
	 * move its cards and build more rows in the closed rail while the picture glides. The room is measured
	 * while the list is uncovered, so it is there in the same update that takes the bar away. Measuring at
	 * the opening would lay out the taller list once, and a list with little to scroll would lose its place.
	 */
	let wrap: HTMLElement | undefined = $state();
	let high = $state(0);
	let barRoom = $state(0);
	$effect(() => {
		if (nav.open || !high) return;
		barRoom = wrap?.closest('.tl-root')?.querySelector<HTMLElement>(':scope > .top')?.offsetHeight ?? 0;
	});

	/** Placed under a card that was opened by its address, before the top bar was ever there. */
	let placedCovered = false;
	$effect(() => {
		if (nav.open || !placedCovered) return;
		placedCovered = false;
		// At once: the browser takes its picture of the closed screen right after this update.
		placeNow();
	});

	let placed = $state(false);
	const userMoves = (): void => {
		pending.at = null;
		endGlide();
	};

	// --- a new question brings the view to Now, wherever it was asked from ---
	let stopGlide: (() => void) | null = null;
	function endGlide(): void {
		stopGlide?.();
		stopGlide = null;
	}
	function toNewCard(): void {
		endGlide();
		if (!sc || !placed) return;
		if (frame) measure();
		pending.at = null;
		// A list that rests at Now stays there by itself.
		if (atNow) return;
		const scroller = sc;
		let there = false;
		const stop = glideToNow(scroller, () => lap, () => {
			there = true;
			stopGlide = null;
			if (sc !== scroller) return;
			atNow = true;
			reading = false;
			stood = scroller.scrollTop;
			onScroll();
		});
		if (!there) stopGlide = stop;
	}
	let lastFresh = nav.freshCardId;
	$effect(() => {
		const id = nav.freshCardId;
		if (id === lastFresh) return;
		lastFresh = id;
		if (id) untrack(toNewCard);
	});
	async function placeAtNow(): Promise<void> {
		await tick();
		placeNow();
	}
	function placeNow(): void {
		if (!sc) return;
		const at = pending.at?.toLowerCase();
		const asked = at
			? [...sc.querySelectorAll<HTMLElement>('[data-label]')].find((h) =>
					(h.dataset.label ?? '').toLowerCase().startsWith(at)
				)
			: undefined;
		const target = asked ?? sc.querySelector('h2.nowh');
		if (target) sc.scrollTop = Math.max(0, topIn(sc, target) - (asked ? 10 : nowOffset(sc, lap)));
		placed = true;
		atNow = false;
		placedCovered = nav.open !== null;
		fx();
	}
	$effect(() => {
		if (timeline.ready && !placed) void placeAtNow();
	});
	let lastProject: string | null | undefined;
	$effect(() => {
		const p = nav.project;
		if (lastProject !== undefined && p !== lastProject) {
			reading = false;
			void placeAtNow();
		}
		lastProject = p;
	});

	function jumpNow(): void {
		const nowH = sc?.querySelector('h2.nowh');
		if (sc && nowH) scrollToEl(sc, nowH, nowOffset(sc, lap));
	}
	function jumpPast(): void {
		const last = sc?.querySelector('.dg:last-of-type');
		if (!sc || !last) return;
		const bottom = topIn(sc, last) + last.getBoundingClientRect().height;
		const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
		sc.scrollTo({ top: Math.max(0, bottom - sc.clientHeight + 130), behavior: reduce ? 'auto' : 'smooth' });
	}

	// --- horizontal swipe between projects ---
	let start: { x: number; y: number; id: number } | null = null;
	function down(e: PointerEvent): void {
		if (swipe.animating || e.pointerType === 'mouse' || list.length < 2) return;
		start = { x: e.clientX, y: e.clientY, id: e.pointerId };
	}
	function move(e: PointerEvent): void {
		if (!start || e.pointerId !== start.id || !pagesEl) return;
		const dx = e.clientX - start.x;
		const dy = e.clientY - start.y;
		if (!swipe.dragging) {
			if (Math.abs(dx) > 12 && Math.abs(dx) > 1.4 * Math.abs(dy)) {
				swipe.dragging = true;
				pagesEl.setPointerCapture(e.pointerId);
			} else if (Math.abs(dy) > 12) {
				start = null;
				return;
			} else return;
		}
		let k = -dx / pagesEl.clientWidth;
		if ((n === 0 && k < 0) || (n === list.length - 1 && k > 0)) k *= 0.2;
		swipe.k = k;
	}
	function up(): void {
		if (!start) return;
		start = null;
		if (!swipe.dragging) return;
		swipe.dragging = false;
		const k = swipe.k;
		slideTo(Math.abs(k) > 0.22 ? n + Math.sign(k) : n);
	}

	onMount(() => () => {
		endGlide();
		if (frame) cancelAnimationFrame(frame);
		if (dateTimer) clearTimeout(dateTimer);
		scrolled.far = false;
		scrolled.next = false;
	});
</script>

<div
	class="tlwrap"
	class:peek={strip.length > 0}
	style:margin-top={nav.open && !opening.ahead && barRoom ? `${barRoom}px` : undefined}
	bind:this={wrap}
	bind:clientHeight={high}
	role="presentation"
	onwheelcapture={userMoves}
	onpointerdowncapture={userMoves}
	onkeydowncapture={userMoves}
	data-testid="tl-timeline" data-ready={timeline.ready} data-count={timeline.all.length}
	data-total={timeline.total}
	data-complete={timeline.complete}
>
	<div class="jp tp">
		<button class="pill2" class:on={toPast} data-testid="tl-jump-past" onclick={jumpPast}>
			<Glyph name="up" size={18} /> Done earlier
		</button>
	</div>
	<div class="date" class:on={dateOn} data-testid="tl-date-pill" aria-hidden={!dateOn}>{dateLabel}</div>

	<div
		class="pages"
		bind:this={pagesEl}
		role="presentation"
		onpointerdown={down}
		onpointermove={move}
		onpointerup={up}
		onpointercancel={up}
	>
		{#each visible as { p, i } (p.id ?? '__all')}
			{#if i === n}
				<div
					class="sc"
					bind:this={sc}
					onscroll={onScroll}
					data-testid="tl-scroll"
					data-page={p.id ?? 'all'}
					style:transform="translateX({(i - n - swipe.k) * 100}%)"
				>
					<div class="in">
						{#if timeline.error}<p class="status" role="alert" data-testid="tl-error">{timeline.error}</p>{/if}
						{#if projectList.error}
							<p class="status" role="alert" data-testid="tl-projects-error">
								{projectList.error}
								<button data-testid="tl-projects-retry" onclick={() => void reloadProjects()}>Try again</button>
							</p>
						{/if}
						{#if !timeline.ready}
							<span role="status" aria-label="Loading your chats" data-testid="tl-loading"></span>
						{:else}
							<TimelineList sections={current} all={p.id === null} current={true} {lap} {reading} />
						{/if}
					</div>
				</div>
			{:else}
				<div class="sc" aria-hidden="true" style:transform="translateX({(i - n - swipe.k) * 100}%)">
					<div class="in"><TimelineList sections={sectionsFor(p)} all={p.id === null} current={false} {lap} /></div>
				</div>
			{/if}
		{/each}
	</div>

	<div class="jp">
		<button class="pill2" class:on={toNow} class:u={!nowAbove} data-testid="tl-jump-now" onclick={jumpNow}>
			<Glyph name="up" size={18} /> Now
		</button>
	</div>

	{#if placed}<NextStrip cards={strip} folded={scrolled.next} toNext={() => sc && jumpToHeading(sc, 'next')} />{/if}

	<Rail scroller={sc} sections={current} {closing} {lap} {currentKey} {atTop} />
</div>
