<!--
  "On its own" as a page of Settings (area E, design version 13, drawing `PG.own`):
  a picture of three cards, one switch per workflow that starts by itself, then what is never done
  without a yes. The switches are the real decisions (./permissions.svelte.ts), not the drawing's
  examples; the drawing's row for code in the cloud is missing until its answer can be read here.
  The picture shows cards that were prepared; while there are none, the next planned runs with
  their time; and nothing when there are neither.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { loadAll, setEnabled, wf } from '../data/workflows.svelte';
	import SettingGroup from '../settings/SettingGroup.svelte';
	import SettingRow from '../settings/SettingRow.svelte';
	import CardPic from '../timeline/CardPic.svelte';
	import { forYouCards, nextCards } from '../timeline/parts';
	import { whyOf } from '../workflows/words';
	import { runsAlone } from './permissions.svelte';
	import { S } from './strings';

	$effect(() => {
		void wf.generation;
		void untrack(loadAll);
	});

	const alone = $derived(runsAlone());

	const prepared = $derived(forYouCards().filter((card) => card.forYouKind === 'prepared'));
	const pictures = $derived((prepared.length ? prepared : nextCards()).slice(0, 3));
	/** Left, right, middle as in the drawing; the middle one lies on top and comes first. */
	const PLACES = ['m', 'l', 'r'] as const;

	/** The row puts its switch back and says "Not saved" when the promise fails. */
	async function saved(result: Promise<boolean>): Promise<void> {
		if (!(await result)) throw new Error(S.failed);
	}
</script>

<div class="own" data-testid="tl-own">
	{#if pictures.length}
		<div class="owp" aria-hidden="true" data-testid="tl-own-picture">
			{#each pictures as card, i (card.id)}
				<span class={PLACES[i]}>
					<CardPic {card} />
					<em><Glyph name={prepared.length ? 'ck' : 'nt'} size={13} width={prepared.length ? 3.2 : 2.2} />{prepared.length ? S.prepared : card.when}</em>
				</span>
			{/each}
		</div>
	{/if}

	{#if alone.length}
		<SettingGroup>
			{#each alone as w (w.id)}
				<SettingRow
					glyph="wf"
					title={w.title}
					note={whyOf(w, wf.details[w.id]?.graph)}
					testId="tl-own-{w.id}"
					checked={w.enabled}
					onSwitch={(on) => saved(setEnabled(w.id, on))}
				/>
			{/each}
		</SettingGroup>
	{/if}
	{#if !wf.ready}<p class="lead" data-testid="tl-own-loading">{S.loading}</p>{/if}
	{#if wf.error}<p class="lead" role="alert" data-testid="tl-own-error">{wf.error}</p>{/if}

	<div data-testid="tl-own-never">
		<SettingGroup heading={S.never} glyph="lock2">
			{#each S.neverList as line (line.glyph)}
				<div class="sr nev">
					<i><Glyph name={line.glyph} size={21} width={1.9} /></i>
					<span><b>{line.text}</b></span>
					<em><Glyph name="lock2" size={18} /></em>
				</div>
			{/each}
		</SettingGroup>
	</div>
</div>

<style>
	/* Clear of the soft edge at the top of the page, with the picture or without it. */
	.own {
		padding-top: 10px;
	}
	.owp {
		height: 204px;
		margin: 0 0 16px;
		border-radius: 26px;
		background: linear-gradient(160deg, #dfe7fd, #eadff8);
		position: relative;
		overflow: hidden;
	}
	:global(.tl-root.dark) .owp {
		background: linear-gradient(160deg, #28304f, #36294c);
	}
	.owp span {
		position: absolute;
		left: 50%;
		top: 27px;
		width: 172px;
		margin-left: -86px;
		padding: 7px 7px 10px;
		border-radius: 20px;
		background: var(--card);
		box-shadow: 0 8px 24px rgb(38 52 110 / 0.2);
	}
	.owp .m {
		z-index: 1;
	}
	.owp .l {
		transform: translate(-92px, 20px) rotate(-8deg) scale(0.86);
	}
	.owp .r {
		transform: translate(92px, 20px) rotate(8deg) scale(0.86);
	}
	.owp em {
		display: flex;
		align-items: center;
		gap: 5px;
		margin: 8px 0 0 5px;
		color: var(--ink);
		font-size: 13.5px;
		font-style: normal;
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
	}
	.owp em :global(svg) {
		flex: none;
		color: var(--ok);
	}
	.lead {
		margin: 14px 2px;
		color: var(--mut);
	}
	.nev {
		cursor: default;
	}
</style>
