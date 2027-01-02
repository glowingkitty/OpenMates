<!--
  TripText: the way of one connection (drawings l23 and l24): each ride from station to station with
  its times in the colours of day and night, the changes between, then tickets and what is worth
  knowing before taking it.
-->
<script lang="ts">
	import { MAX_WIDTH_AIRLINE_LOGO_FULLSCREEN, proxyImage } from '@openmates/ui/src/utils/imageProxy';
	import type { Content } from '../pictures/results/fields';
	import { S } from './strings';
	import TravelTime from './TravelTime.svelte';
	import type { Stop, Trip } from './trip';

	let { content }: { content: Content; used: string } = $props();

	const trip = $derived(content.trip as Trip);
	let failed = $state<string[]>([]);
</script>

{#snippet stop(s: Stop)}
	<div class="stop" data-testid="tl-trip-stop">
		<TravelTime time={s.time} byDay={s.byDay} />
		<div>
			<strong>{s.station}</strong>
			{#if s.platform}<small class:warn={s.moved}>{s.moved ? S.newPlatform(s.platform) : S.platform(s.platform)}</small>{/if}
			{#if s.delay || s.planned}<small class:warn={s.late}>{[s.delay, s.planned && S.plannedAt(s.planned)].filter(Boolean).join(', ')}</small>{/if}
		</div>
	</div>
{/snippet}

{#each trip.legs as leg, l (l)}
	{#if leg.name}<h2 data-testid="tl-trip-leg">{leg.name}</h2>{/if}
	{#each leg.rides as ride, n (n)}
		{@const change = leg.changes[n]}
		<div data-testid="tl-trip-ride">
			{@render stop(ride.from)}
			<div class="ride">
				<i class:day={ride.from.byDay === true && ride.to.byDay !== false} class:night={ride.from.byDay === false && ride.to.byDay !== true} class:dusk={ride.from.byDay === true && ride.to.byDay === false} class:dawn={ride.from.byDay === false && ride.to.byDay === true}></i>
				<div>
					<p>
						{#if ride.logo && !failed.includes(ride.logo)}<img src={proxyImage(ride.logo, MAX_WIDTH_AIRLINE_LOGO_FULLSCREEN)} alt="" crossorigin="anonymous" width="22" height="22" onerror={() => (failed = [...failed, ride.logo])} />{/if}{ride.words}
					</p>
					{#if ride.cancelled}<p class="warn" data-testid="tl-trip-cancelled">{S.cancelled}</p>{/if}
					{#each ride.notes as note, i (i)}<small>{note}</small>{/each}
				</div>
			</div>
			{@render stop(ride.to)}
		</div>
		{#if change}
			<div class="change" data-testid="tl-trip-change">
				<span class:moon={change.overnight}>
					{#if change.overnight}<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 019.5 4 8.5 8.5 0 1020 14.5z" fill="currentColor" /></svg>{/if}
					{#if change.lasts}<b>{change.lasts}</b>{/if}
					{change.words}
				</span>
				{#if change.warning}<small class="warn">{change.warning}</small>{/if}
				{#if change.notes.length}<small>{change.notes.join(', ')}</small>{/if}
				{#if change.nearby.length}<small data-testid="tl-trip-nearby">{change.nearby.join(', ')}{change.nearbyFrom ? ` (${change.nearbyFrom})` : ''}</small>{/if}
			</div>
		{/if}
	{/each}
{/each}

{#if trip.tickets.length}
	<h2>{S.separate(trip.tickets.length)}</h2>
	{#each trip.tickets as ticket, n (n)}
		<div class="ticket" data-testid="tl-trip-ticket">
			<div><strong>{ticket.route}</strong>{#if ticket.times}<small>{ticket.times}</small>{/if}</div>
			<span>{ticket.price}</span>
			{#if ticket.href}<a href={ticket.href} target="_blank" rel="noopener noreferrer">{ticket.book}</a>{/if}
		</div>
	{/each}
	{#each trip.ticketNotes as note, n (n)}<p class="note">{note}</p>{/each}
{/if}
{#if trip.priceNote || trip.notes.length || trip.track.length > 1}
	<div class="know" data-testid="tl-trip-notes">
		{#if trip.priceNote}<p class="note">{trip.priceNote}</p>{/if}
		{#each trip.notes as note, n (n)}<p class="note">{note}</p>{/each}
		{#if trip.track.length > 1}<a class="note" href="https://www.flightradar24.com" target="_blank" rel="noopener noreferrer">{S.trackFrom('Flightradar24')}</a>{/if}
	</div>
{/if}

<style>
	h2 {
		margin: 22px 0 12px;
		font-size: 18px;
		font-weight: 600;
		color: var(--ink);
	}
	h2:first-child {
		margin-top: 4px;
	}
	.stop,
	.ride {
		display: grid;
		grid-template-columns: 84px 1fr;
		gap: 14px;
		color: var(--ink);
	}
	.stop > div {
		padding-top: 3px;
	}
	strong {
		display: block;
		font-size: 18px;
		font-weight: 600;
		line-height: 1.3;
		overflow-wrap: anywhere;
	}
	small {
		display: block;
		margin-top: 2px;
		font-size: 14px;
		line-height: 1.4;
		color: var(--mut);
		overflow-wrap: anywhere;
	}
	.ride {
		min-height: 58px;
		margin: 5px 0;
	}
	.ride > div {
		align-self: center;
		padding: 8px 0;
	}
	i {
		justify-self: center;
		width: 8px;
		margin-right: 12px;
		background: var(--bi);
	}
	i.day {
		background: #f7c64a;
	}
	i.night {
		background: #2b3a86;
	}
	i.dusk {
		background: linear-gradient(#f7c64a, #f2936b, #2b3a86);
	}
	i.dawn {
		background: linear-gradient(#2b3a86, #f2936b, #f7c64a);
	}
	p {
		margin: 0;
		font-size: 16px;
		line-height: 1.4;
		color: var(--mut);
		overflow-wrap: anywhere;
	}
	img {
		margin-right: 7px;
		border-radius: 50%;
		vertical-align: -5px;
		background: #fff;
	}
	.warn {
		color: var(--askt);
		font-weight: 600;
	}
	.change {
		margin: 12px 0;
	}
	.change span {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 32px;
		padding: 4px 14px 4px 12px;
		border-radius: 16px;
		font-size: 15.5px;
		background: var(--btn);
		color: var(--ink);
	}
	.change b {
		white-space: nowrap;
	}
	.change .moon {
		background: linear-gradient(90deg, #3a4aa0, #26327a);
		color: #fff;
	}
	.ticket {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 4px 12px;
		padding: 12px 14px;
		margin-bottom: 9px;
		border-radius: 18px;
		color: var(--ink);
		background: var(--btn);
	}
	.ticket strong,
	.ticket span {
		font-size: 16px;
		font-weight: 600;
	}
	.ticket a {
		grid-column: 1 / 3;
	}
	a {
		display: flex;
		align-items: center;
		min-height: 44px;
		font-size: 16px;
		color: var(--bi);
	}
	.know {
		margin-top: 20px;
	}
	.note {
		margin-bottom: 7px;
		font-size: 15px;
	}
</style>
