<!--
  TimelineList: the content of one project page of the timeline, top to bottom:
  the "older chats" row, past days (done cards, faded until scrolled up), Running in pairs,
  one large card under Now while something runs, needs input or has just finished (in the morning
  and evening the summary instead), quiet hours,
  Next and For you. A section without entries is left out (contract: never invent content).
  Only the current page carries card identities (view-transition `c-<id>`, test ids), so a
  card that is also on a neighbour page during a swipe is never named twice.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import type { TimelineCard, TimelineSections } from '../core/types';
	import { cardName, nav, openCard, openChatOf, opening } from '../core/nav.svelte';
	import { screenOf } from '../core/screenOf';
	import Glyph from '../core/Glyph.svelte';
	import StarterCards from '../first/StarterCards.svelte';
	import CardPic from './CardPic.svelte';
	import PlanCard from './PlanCard.svelte';
	import { closingOf, runningLabel } from './closing';
	import { IdeaCard, QuietSection, SummaryCard, forYouError, nextError, summaryOf } from './parts';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { timeline } from '../data/cards.svelte';
	import { loadOlder } from '../data/source';
	import { dayLabel, dayLongLabel } from '../data/days';
	import { longRows, titleKeeper, titleMeasure, type Held } from './titleLines';
	import { isAtWork, lastIsQuestion } from '../data/cardPictures.svelte';
	import { hasUnsent } from '../data/unsent.svelte';
	import { T } from './strings';

	let {
		sections,
		all,
		current,
		lap,
		reading = false
	}: { sections: TimelineSections; all: boolean; current: boolean; lap: boolean; /** Someone reads further up than Now. */ reading?: boolean } = $props();

	const summary = $derived(all ? summaryOf(nav.dayPart) : null);
	const has = $derived(new Set(closingOf(sections, all, nav.dayPart).map((h) => h.key)));

	/** Between the two cards of a row (timeline.css `.g`). */
	const GAP = { phone: 12, lap: 24 };
	let width = $state(0);
	let root: HTMLDivElement | undefined = $state();
	let fonts = $state(0);
	onMount(() => {
		// Titles are measured again once the page's font is there.
		void document.fonts.ready.then(() => (fonts += 1));
	});
	const measure = $derived.by(() => {
		void fonts;
		return root ? titleMeasure(getComputedStyle(root).fontFamily) : null;
	});
	const cell = $derived((width - (lap ? GAP.lap : GAP.phone)) / 2);
	const keepTitles = titleKeeper();
	const none: Held = new Map();
	const held = $derived(
		measure && width ? keepTitles(sections.past.flatMap((day) => day.cards), reading, cell, measure) : none
	);

	/** A new chat shows its question as its picture; the title line stays empty until the chat has its name. */
	const waitsForName = (c: TimelineCard): boolean => c.state === 'running' && timeline.unnamed.has(c.id);
	/** Only the picture of the card that opens or closes is named, and only on the current page. */
	const vt = (c: TimelineCard): string | undefined => (current ? cardName(c.id) : undefined);
	/**
	 * Back from an opened card the whole card of Now glides as one, as in the prototype; its picture
	 * alone would leave the white card empty until it lands. On the way in only the picture glides.
	 */
	let returning = $state(false);
	$effect.pre(() => {
		if (opening.ahead) return;
		if (nav.open) returning = true;
		else if (!sections.now || !vt(sections.now)) returning = false;
	});
</script>

{#snippet small(c: TimelineCard, past: boolean)}
	{@const lines = past ? held.get(c.id) : undefined}
	<button
		class="c"
		class:past
		class:qn={c.state === 'needs_you'}
		aria-label={c.title && !waitsForName(c) ? undefined : c.title || T.openUnnamed}
		onclick={() => openCard(c.id, screenOf(c))}
		data-testid={current ? 'tl-card' : undefined}
		data-card-id={current ? c.id : undefined}
		data-name-unread={current && timeline.unread.has(c.id) ? '' : undefined}
		data-state={isAtWork(c) ? 'running' : c.state}
		data-time={c.time}
	>
		<span class="pw tl-glide" style:view-transition-name={vt(c)}><CardPic card={c} /></span>
		<span class="t">
			<!-- The icon stands in the first line only, the second line has the full width. -->
			<div>{#if c.project}<ProjectIcon icon={c.project.icon} category={c.project.category} />{/if}<h3 class:held={lines !== undefined} style:--lines={lines}>{waitsForName(c) ? '' : c.title}</h3></div>
			{#if c.state === 'done' && !isAtWork(c) && lastIsQuestion(c.id) === false}
				<span class="tick" data-testid={current ? 'tl-tick' : undefined}><Glyph name="ck" size={13} width={3.2} label={T.answered} /></span>
			{:else if c.state === 'done' && !isAtWork(c)}
				<!-- No tick without a known answer. The room stays, so titles wrap the same. -->
				<span class="unmarked"></span>
			{:else if c.state === 'needs_you'}
				<i class="qm" title={hasUnsent(c.id) ? T.unsent : undefined}>?</i>
			{:else}
				<span class="dots" aria-label="Running"><i></i><i></i><i></i></span>
			{/if}
		</span>
	</button>
{/snippet}

<div class="tlv" bind:this={root} bind:clientWidth={width}>
	<div class="older" class:all={timeline.complete} data-testid={current ? 'tl-older' : undefined}>
		{#if timeline.complete}
			<span></span>
		{:else if timeline.loadingOlder}
			<span>Loading older chats…</span>
		{:else if current}
			<button data-testid="tl-load-older" onclick={() => void loadOlder()}>Show older chats</button>
		{/if}
	</div>

	{#each sections.past as day (day.dayKey)}
		<section
			class="dg"
			data-day={day.dayKey}
			data-label={dayLongLabel(day.cards[0].time)}
			style:--rows={Math.ceil(day.cards.length / 2)}
			style:--long={measure && width ? longRows(day.cards, cell, measure, held) : 0}
		>
			<h2>
				<span class="hi"><Glyph name="dn2" size={19} /></span>{day.label}
			</h2>
			<div class="g">
				{#each day.cards as c (c.id)}{@render small(c, true)}{/each}
			</div>
		</section>
	{/each}

	{#if sections.running.length > 0}
		{@const label = runningLabel(sections.running)}
		<h2 class="big runh" data-day="running" data-label={label}>
			<span class="hi"><Glyph name={label === T.running ? 'rn' : 'ck'} size={19} /></span>{label}
		</h2>
		<div class="g run">
			{#each sections.running as c (c.id)}{@render small(c, false)}{/each}
		</div>
	{/if}

	<!-- With nothing to show, no heading and no words: Next and For you move up. The place itself stays for the jumps. -->
	<h2 class="big nowh" class:withhero={!!sections.now} class:bare={!summary && !sections.now} data-day="now" data-label="Now">
		{#if !summary && !sections.now}
			<!-- empty -->
		{:else if summary}
			<span class="hi"><Glyph name={summary === 'morning' ? 'cf' : 'su'} size={19} /></span>{summary === 'morning' ? 'Good morning' : 'Good evening'}
		{:else}
			<span class="hi"><Glyph name="nw" size={19} /></span>Now
		{/if}
	</h2>
	{#if summary && SummaryCard}
		<div class="nowx"><SummaryCard which={summary} /></div>
	{:else if sections.now}
		{@const c = sections.now}
		<div class="nowx">
			<div
				class="hero"
				data-testid={current ? 'tl-card' : undefined}
				data-card-id={current ? c.id : undefined}
				data-name-unread={current && timeline.unread.has(c.id) ? '' : undefined}
				data-state={isAtWork(c) ? 'running' : c.state}
				data-hero="true"
				style:view-transition-name={returning ? vt(c) : undefined}
			>
				<button class="rg tl-glide" style:view-transition-name={returning ? undefined : vt(c)} aria-label={c.title || T.openUnnamed} data-testid={current ? 'tl-hero-open' : undefined} onclick={() => openCard(c.id, screenOf(c))}>
					<CardPic card={c} />
				</button>
				<div class="t">
					{#if c.project}<ProjectIcon icon={c.project.icon} category={c.project.category} />{/if}
					<div>
						<h3 class:unnamed={timeline.unnamed.has(c.id)}>{waitsForName(c) ? '' : c.title}</h3>
						{#if c.state === 'needs_you'}
							<p class="ni" data-testid={current ? 'tl-hero-asks' : undefined}><i class="qm">?</i> {hasUnsent(c.id) ? T.unsent : 'Needs your input'}</p>
						{:else if c.state === 'done' && !isAtWork(c)}
							<p class="w">
								{c.line ?? dayLabel(c.time)}
							</p>
						{:else}
							<p class="w">
								<span class="dots"><i></i><i></i><i></i></span>
								{c.line ?? (waitsForName(c) ? T.starting : T.working)}
							</p>
						{/if}
					</div>
					<button
						class="chatb"
						aria-label="Open the chat"
						onclick={() => openChatOf(c.id)}
						data-testid={current ? 'tl-hero-chat' : undefined}
					>
						<Glyph name="ch" size={22} />
					</button>
				</div>
				{#if c.progress && c.progress.total > 0}
					<div class="pb"><i style:transform="scaleX({c.progress.done / c.progress.total})" style:transform-origin="left"></i></div>
				{/if}
			</div>
		</div>
	{/if}
	{#if has.has('quiet') && QuietSection}
		<h2 class="big" data-day="quiet" data-label="Quiet hours">
			<span class="hi"><Glyph name="mo" size={19} /></span>Quiet hours
		</h2>
		<QuietSection />
	{/if}

	{#if has.has('next')}
		<h2 class="big" data-day="next" data-label="Next">
			<span class="hi"><Glyph name="nt" size={19} /></span>Next
		</h2>
		{#if all && nextError()}<p class="status" role="alert" data-testid={current ? 'tl-next-error' : undefined}>{nextError()}</p>{/if}
		<div class="g nx">
			{#each sections.next as c (c.id)}<PlanCard card={c} {current} name={vt(c)} />{/each}
		</div>
	{/if}

	{#if has.has('foryou')}
		<h2 class="big" data-day="foryou" data-label="For you">
			<span class="hi"><Glyph name="sp" size={19} /></span>For you
		</h2>
		{#if forYouError() && !sections.starters}<p class="status" role="alert" data-testid={current ? 'tl-foryou-error' : undefined}>{forYouError()}</p>{/if}
		{#if sections.starters}
			<StarterCards {current} />
		{:else}
			<div class="g fy">
				{#each sections.forYou as c (c.id)}
					{#if c.forYouKind === 'idea' && IdeaCard}<IdeaCard card={c} {current} name={vt(c)} />{:else}<PlanCard card={c} {current} name={vt(c)} />{/if}
				{/each}
			</div>
		{/if}
	{/if}
	{#if lap}<div class="tail"></div>{/if}
</div>
