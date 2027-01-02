<!-- TravelTime: a time at a station in the colours of day or night (drawing of 26 Dec, `.trl`). -->
<script lang="ts">
	let { time, byDay }: { time: string; /** Whether the sun is up there; undefined when that is not known. */ byDay?: boolean } = $props();
</script>

<b class:day={byDay === true} class:night={byDay === false} data-testid="tl-travel-time">
	{#if byDay}
		<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" /></svg>
	{:else if byDay === false}<svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 019.5 4 8.5 8.5 0 1020 14.5z" fill="currentColor" /></svg>{/if}{time}
</b>

<style>
	b {
		flex: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		height: 30px;
		padding: 0 11px;
		border-radius: 15px;
		font-size: 16px;
		font-weight: 700;
		white-space: nowrap;
		background: var(--btn);
	}
	.day,
	.night {
		padding-left: 8px;
	}
	.day {
		background: #ffe9a8;
		color: #5a3d00;
	}
	.night {
		background: linear-gradient(90deg, #3a4aa0, #26327a);
		color: #fff;
	}
</style>
