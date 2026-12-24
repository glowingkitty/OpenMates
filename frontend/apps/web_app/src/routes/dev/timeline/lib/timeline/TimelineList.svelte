<!--
  TimelineList: the content of one project page of the timeline, top to bottom:
  the "older chats" row, past days (done cards, faded until scrolled up), Running in pairs,
  exactly one large card under Now, then the empty note. Next and For you are left out until
  they have a real source (contract: never invent content).
  Only the current page carries card identities (view-transition `c-<id>`, test ids), so a
  card that is also on a neighbour page during a swipe is never named twice.
-->
<script lang="ts">
	import type { TimelineCard, TimelineSections } from '../core/types';
	import { nav, openCard, openChatOf } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import CardPic from './CardPic.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { timeline, loadOlder } from '../data/cards.svelte';
	import { dayLongLabel } from '../data/days';

	let {
		sections,
		current,
		lap
	}: { sections: TimelineSections; current: boolean; lap: boolean } = $props();

	/** The opened card's screen carries the name while it is open: two live ones cancel the glide. */
	const vt = (c: TimelineCard): string | undefined =>
		current && !(nav.open?.kind === 'card' && nav.open.id === c.id) ? `c-${c.id}` : undefined;
</script>

{#snippet small(c: TimelineCard, past: boolean)}
	<button
		class="c"
		class:past
		class:qn={c.state === 'needs_you'}
		onclick={() => openCard(c.id)}
		data-testid={current ? 'tl-card' : undefined}
		data-card-id={current ? c.id : undefined}
		data-state={c.state}
		data-time={c.time}
		style:view-transition-name={vt(c)}
	>
		<CardPic card={c} withTitle={false} />
		<span class="t">
			{#if c.project}<ProjectIcon icon={c.project.icon} category={c.project.category} />{/if}
			<div><h3>{c.title}</h3></div>
			{#if c.state === 'done'}
				<span class="tick"><Glyph name="ck" size={12} width={3} /></span>
			{:else if c.state === 'needs_you'}
				<i class="qm">?</i>
			{:else}
				<span class="dots" aria-label="Running"><i></i><i></i><i></i></span>
			{/if}
		</span>
	</button>
{/snippet}

<div class="tlv">
	<div class="older" data-testid={current ? 'tl-older' : undefined}>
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
		>
			<h2>
				<span class="hi"><Glyph name="dn2" size={14} /></span>
				{day.label}
			</h2>
			<div class="g">
				{#each day.cards as c (c.id)}{@render small(c, true)}{/each}
			</div>
		</section>
	{/each}

	{#if sections.running.length > 0}
		<h2 class="big runh" data-day="running" data-label="Running">
			<span class="hi"><Glyph name="rn" size={18} /></span> Running
		</h2>
		<div class="g run">
			{#each sections.running as c (c.id)}{@render small(c, false)}{/each}
		</div>
	{/if}

	<h2 class="big nowh" class:withhero={!!sections.now} data-day="now" data-label="Now">
		<span class="hi"><Glyph name="nw" size={18} /></span> Now
	</h2>
	{#if sections.now}
		{@const c = sections.now}
		<div class="nowx">
			<div
				class="hero"
				data-testid={current ? 'tl-card' : undefined}
				data-card-id={current ? c.id : undefined}
				data-state={c.state}
				data-hero="true"
				style:view-transition-name={vt(c)}
			>
				<button class="rg" data-testid={current ? 'tl-hero-open' : undefined} onclick={() => openCard(c.id)}>
					<CardPic card={c} withTitle={!c.picture?.url} />
				</button>
				<div class="t">
					{#if c.project}<ProjectIcon icon={c.project.icon} category={c.project.category} />{/if}
					<div>
						<h3>{c.title}</h3>
						{#if c.state === 'needs_you'}
							<p class="ni"><i class="qm">?</i> Needs your input</p>
						{:else}
							<p class="w">
								<span class="dots"><i></i><i></i><i></i></span>
								{#if c.line}{c.line}{/if}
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
	{:else}
		<p class="empty" data-testid={current ? 'tl-now-empty' : undefined}>Nothing is running here.</p>
	{/if}
	{#if lap}<div class="tail"></div>{/if}
</div>
