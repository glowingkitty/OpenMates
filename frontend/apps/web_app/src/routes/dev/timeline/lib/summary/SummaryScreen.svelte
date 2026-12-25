<!--
  SummaryScreen (entry, mounted by the shell over the stage while a summary is open): the morning
  or evening summary, full screen (pictures smorn, seve, L_smorn; prototype `sumv`). Title and
  time, a strip that jumps to the open questions, the finished chats with picture and title,
  the questions themselves and, in the morning, what is planned for today. Each
  opens its card; back returns to the same place. The line below a title is left out: a chat's stored
  summary is a note for the assistant, not a text for the person. Left out until they have real data: Listen, the
  chat "My days", and the section Goes on tonight.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { back, nav, openCard } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import CardPic from '../timeline/CardPic.svelte';
	import { chatLook, timeline } from '../data/cards.svelte';
	import { lastIsQuestion } from '../data/cardPictures.svelte';
	import { myDays, quietTimes } from '../data/myDays.svelte';
	import { keepPlace, placeOf } from './scrollPlace';
	import { T } from '../timeline/strings';
	import { S, type Which } from './strings';

	const which = $derived<Which>(nav.open?.kind === 'summary' ? nav.open.which : 'morning');
	const results = $derived(myDays[which]);
	const questions = $derived(myDays.questions);
	const today = $derived(which === 'morning' ? myDays.today : []);
	const todayError = $derived(which === 'morning' ? myDays.todayError : null);

	let scroller: HTMLElement;
	let waiting = $state<HTMLElement>();
	onMount(() => {
		scroller.scrollTop = placeOf(which);
	});

	function toQuestions(): void {
		const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
		waiting?.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
	}

	function onKey(e: KeyboardEvent): void {
		if (e.key === 'Escape' && !nav.typing && !nav.drawer && !e.defaultPrevented) back();
	}
</script>

<svelte:window onkeydown={onKey} />

<section class="screen" data-testid="tl-summary" data-which={which} aria-label={S.title[which]}>
	<header>
		<button class="rb" onclick={back} aria-label={S.back} data-testid="tl-summary-back">
			<Glyph name="ba" size={23} width={2.4} />{#if nav.device === 'laptop'}{S.back}{/if}
		</button>
		<b>{S.myDays}</b>
		<span class="gap"></span>
	</header>

	<div class="smv" bind:this={scroller} onscroll={() => keepPlace(which, scroller.scrollTop)} data-testid="tl-summary-scroll">
		<div class="smh">
			<h1>{S.title[which]}</h1>
			<p data-testid="tl-summary-when">{which === 'morning' ? S.night(quietTimes()) : S.day(myDays.day)}</p>
		</div>

		{#if questions.length > 0}
			<button class="swt" onclick={toQuestions} data-testid="tl-summary-to-questions">
				<em class="qm">?</em>{S.questions(questions.length, which)}
				<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6" /></svg>
			</button>
		{/if}

		{#if results.length > 0}
			<div class="smg">
				{#each results as c, i (c.id)}
					{@const look = c.project ?? chatLook(c.id)}
					<button class="smi" class:b={i === 0} onclick={() => openCard(c.id)} data-testid="tl-card" data-card-id={c.id}>
						<span class="pc" style:view-transition-name="sm-{c.id}"><CardPic card={c} /></span>
						<span class="t">
							{#if look}<ProjectIcon icon={look.icon} category={look.category} />{/if}
							<span class="tx">
								<b>{c.title}</b>
							</span>
							{#if lastIsQuestion(c.id) === false}<span class="tick" data-testid="tl-summary-tick"><Glyph name="ck" size={13} width={3.2} label={T.answered} /></span>{:else}<span class="unmarked"></span>{/if}
						</span>
					</button>
				{/each}
			</div>
		{:else}
			<p class="note" data-testid="tl-summary-empty">{timeline.ready ? S.nothing : S.loading}</p>
		{/if}

		{#if questions.length > 0}
			<h2 bind:this={waiting}>
				<span class="hi"><Glyph name={which === 'evening' ? 'nt' : 'qu'} size={19} /></span>{S.waiting[which]}
			</h2>
			{#each questions as c (c.id)}
				<button class="srw" onclick={() => openCard(c.id)} data-testid="tl-card" data-card-id={c.id}>
					<span class="sp"><CardPic card={c} /></span>
					<span class="tx"><b>{c.title}</b><small>{c.question?.heading}</small></span>
					<em class="qm">?</em>
				</button>
			{/each}
		{/if}

		{#if today.length > 0 || todayError}
			<h2><span class="hi"><Glyph name="dt" size={19} /></span>{S.today}</h2>
			{#each today as c (c.id)}
				<button class="srw" onclick={() => openCard(c.id)} data-testid="tl-summary-today" data-card-id={c.id}>
					<span class="sp"><CardPic card={c} /></span>
					<span class="tx"><b>{S.planned(c.when, c.title)}</b><small>{c.line ?? c.origin}</small></span>
				</button>
			{/each}
			{#if todayError}<p class="note" role="alert">{todayError}</p>{/if}
		{/if}
	</div>
</section>

<style>
	.screen {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}
	header {
		flex: none;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		padding: 16px 14px 8px;
	}
	header b {
		flex: 1;
		text-align: center;
		font-size: 17px;
		font-weight: 600;
	}
	.rb,
	.gap {
		flex: none;
		min-width: 44px;
		height: 44px;
	}
	.rb {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 9px;
		border-radius: 22px;
		background: var(--btn);
		color: var(--bi);
		font-size: 15px;
		font-weight: 600;
	}
	.smv {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		scrollbar-width: none;
		overscroll-behavior: contain;
		width: 100%;
		max-width: 760px;
		margin: 0 auto;
		padding: 6px 16px 24px;
	}
	.smh {
		display: flex;
		flex-direction: column;
		justify-content: center;
		min-height: 58px;
		padding: 2px 2px 14px;
	}
	h1 {
		margin: 0;
		font-size: 25px;
		font-weight: 700;
		line-height: 1.15;
	}
	.smh p,
	.note {
		margin: 2px 0 0;
		color: var(--mut);
		font-size: 15px;
	}
	.swt {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		min-height: 50px;
		margin-bottom: 14px;
		padding: 0 16px 0 13px;
		border-radius: 25px;
		background: var(--ask);
		color: var(--askt);
		font-size: 16px;
		font-weight: 600;
	}
	.swt svg {
		margin-left: auto;
	}
	:global(.eve) .swt {
		background: var(--btn);
		color: var(--ink);
	}
	.smg {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 18px 12px;
	}
	.smi {
		display: block;
		align-self: start;
		border-radius: 22px;
	}
	.smi.b {
		grid-column: 1 / 3;
	}
	.pc {
		display: block;
		border-radius: 20px;
		overflow: hidden;
	}
	.pc :global(.pic) {
		border-radius: 20px;
	}
	.smi.b .pc :global(.pic) {
		aspect-ratio: 1.9;
	}
	.t {
		display: flex;
		align-items: flex-start;
		gap: 9px;
		padding: 9px 4px 4px;
	}
	.tx {
		flex: 1;
	}
	.tx b {
		display: block;
		font-size: 15.5px;
		font-weight: 600;
		line-height: 1.25;
	}
	.smi.b b {
		font-size: 19px;
	}
	.tx b,
	.tx small {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
	}
	/* Half the width of a phone holds two or three words in a line: a title is read in full. */
	.smi .tx b {
		-webkit-line-clamp: 4;
		line-clamp: 4;
	}
	/* Lower than a card: a line without room moves to the second column, out of sight. */
	.pc :global(.dp.dp:not(.dp-table, .dp-code) .dp-page) {
		flex-wrap: wrap;
	}
	.tx small {
		margin-top: 2px;
		color: var(--mut);
		font-size: 14px;
		line-height: 1.3;
	}
	h2 {
		margin: 26px 2px 10px;
		font-size: 19px;
		font-weight: 700;
	}
	h2 .hi {
		opacity: 0.85;
	}
	.srw {
		display: flex;
		align-items: center;
		gap: 13px;
		width: 100%;
		margin-top: 9px;
		padding: 8px 14px 8px 8px;
		border-radius: 20px;
		background: var(--card);
		box-shadow: 0 2px 10px rgba(38, 52, 110, 0.1);
	}
	.sp {
		flex: none;
		width: 88px;
	}
	.sp :global(.pic) {
		border-radius: 14px;
	}
	.sp :global(.pic.none) {
		--pi-size: 28px;
		padding: 0;
	}
	:global(.lap) header {
		padding: 18px 26px 10px;
	}
	:global(.lap) .rb,
	:global(.lap) .gap {
		min-width: 91px;
	}
	:global(.lap) .rb {
		padding: 0 18px 0 14px;
	}
	:global(.lap) .smv {
		max-width: 900px;
	}
	:global(.lap) .smg {
		grid-template-columns: 1.75fr 1fr;
		gap: 14px 18px;
	}
	:global(.lap) .smi.b {
		grid-column: 1;
		grid-row: 1 / 3;
	}
	:global(.lap) .smi:not(.b) .pc :global(.pic) {
		aspect-ratio: 2;
	}
</style>
