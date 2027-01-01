<!--
  ConnectionRows: the connections a search found (drawing of 26 Dec, `.trl`), a line each: leaves, a
  bar as long as the way takes, arrives, each in the colours of day or night; below it duration and
  changes; at the right the price. A tap opens the connection; Back leads to the list again.
-->
<script lang="ts">
	import type { Content } from '../pictures/results/fields';
	import type { Connection } from './connection';
	import type { FoundConnections } from './connections.svelte';
	import { S } from './strings';

	let { content }: { content: Content; used: string } = $props();

	const found = $derived(content.found as FoundConnections);
	const longest = $derived(Math.max(1, ...found.ready.map((c) => c.minutes)));

	/** Announced from the line itself, so the frame knows that it was opened from this list (card/EmbedOverlay.svelte). */
	function open(e: MouseEvent, { embedId, type }: Connection): void {
		const detail = { embedId, embedType: type, sourceChatId: found.chatId };
		e.currentTarget?.dispatchEvent(new CustomEvent('embedfullscreen', { detail, bubbles: true }));
	}

	const sky = (byDay: boolean | undefined): string => (byDay === undefined ? 'var(--bi)' : byDay ? 'var(--sun)' : 'var(--night)');
	const ground = (c: Connection): string => {
		const [a, b] = [sky(c.leavesByDay), sky(c.arrivesByDay)];
		return a === b || c.leavesByDay === undefined || c.arrivesByDay === undefined ? a : `linear-gradient(90deg, ${a}, var(--dusk), ${b})`;
	};
</script>

{#snippet moon(size: number)}
	<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 019.5 4 8.5 8.5 0 1020 14.5z" fill="currentColor" /></svg>
{/snippet}

{#snippet time(clock: string, byDay: boolean | undefined)}
	<b class="t" class:day={byDay === true} class:night={byDay === false}>
		{#if byDay}
			<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" /></svg>
		{:else if byDay === false}{@render moon(15)}{/if}{clock}
	</b>
{/snippet}

<div class="rows" data-testid="tl-connections">
	{#each found.places as c, n (n)}
		{#if c === 'waits'}
			<div class="row waits" aria-hidden="true" data-testid="tl-connection-waits"></div>
		{:else if c}
			<button class="row" disabled={!c.embedId} onclick={(e) => open(e, c)} data-testid="tl-connection">
				<span class="way">
					{@render time(c.leaves, c.leavesByDay)}
					<i style:width="{Math.round((c.minutes / longest) * 66)}px" style:background={ground(c)}></i>
					{@render time(c.arrives, c.arrivesByDay)}
				</span>
				<small>
					{[found.dayOf(c), c.detail].filter(Boolean).join(', ')}
					{#if c.overnight}<em class="moon">{@render moon(13)}{S.overnight}</em>{/if}
					{#if c.warning}<em class="warn">{c.warning}</em>{/if}
				</small>
				<span class="price">{c.price}</span>
				{#if c.embedId}<svg class="go" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>{/if}
			</button>
		{/if}
	{/each}
</div>

<style>
	.rows {
		/* Drawn colours of the sky over the way. */
		--sun: #f7c64a;
		--dusk: #f2936b;
		--night: #2b3a86;
		display: grid;
		gap: 9px;
	}
	.row {
		display: grid;
		grid-template-columns: 1fr auto 18px;
		gap: 5px 10px;
		align-items: center;
		width: 100%;
		min-height: 74px;
		padding: 13px 10px 12px 12px;
		border-radius: 20px;
		text-align: left;
		color: var(--ink);
		background: var(--card);
		box-shadow:
			inset 0 0 0 1px var(--line),
			0 2px 8px rgba(30, 40, 90, 0.06);
	}
	.waits {
		opacity: 0.5;
	}
	.way {
		display: flex;
		align-items: center;
		gap: 7px;
		min-width: 0;
	}
	.t {
		flex: none;
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: 30px;
		padding: 0 11px;
		border-radius: 15px;
		font-size: 16px;
		font-weight: 700;
		white-space: nowrap;
		background: var(--btn);
	}
	.t.day,
	.t.night {
		padding-left: 8px;
	}
	.t.day {
		background: #ffe9a8;
		color: #5a3d00;
	}
	.t.night {
		background: linear-gradient(90deg, #3a4aa0, #26327a);
		color: #fff;
	}
	i {
		flex: 0 1 auto;
		height: 6px;
		min-width: 14px;
		border-radius: 3px;
	}
	small {
		grid-column: 1;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		font-size: 14px;
		color: var(--mut);
	}
	em {
		font-style: normal;
		font-weight: 600;
		font-size: 13px;
	}
	.moon {
		background: var(--night);
		color: #fff;
		border-radius: 11px;
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 9px 2px 7px;
	}
	.warn {
		color: var(--askt);
	}
	.price {
		grid-column: 2;
		grid-row: 1 / 3;
		max-width: 110px;
		font-size: 17px;
		font-weight: 600;
		text-align: right;
	}
	.go {
		grid-column: 3;
		grid-row: 1 / 3;
		color: var(--bi);
	}
</style>
