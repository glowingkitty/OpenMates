<!--
  WorkflowView: one workflow (prototype `workflow()`): header, Run now + On switch, tabs
  Steps / Runs. Steps walk the real graph; Runs list the real runs, each with the picture of the
  chat it wrote; one without a chat that can be opened (none, deleted, hidden, not readable) shows
  the workflow's own symbol, as the header does, and is no button to press. Reads nav.workflowId and
  nav.workflowTab. Run now and the switch call the real workflow store.
-->
<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { workflowIcon } from '@openmates/ui/src/components/workflows/workflowBuilder';
	import { go, nav, openCard } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { screenOf } from '../core/screenOf';
	import { timelineCard } from '../projects/chatCards';
	import { timeline } from '../data/cards.svelte';
	import { loadOlder } from '../data/source';
	import CardPic from '../timeline/CardPic.svelte';
	import '../timeline/timeline.css';
	import { loadOne, refreshOne, runNow, setEnabled, wf } from '../data/workflows.svelte';
	import Chain from './Chain.svelte';
	import { RUN_NOW } from './palette';
	import { plain, spoken } from './plainText';
	import { S } from './strings';
	import { chatOfRun } from './runChat';
	import { runPlace } from './runPlace.svelte';
	import { runLabel, runNote, runState } from './words';

	const id = $derived(nav.workflowId);
	const detail = $derived(id ? wf.details[id] : undefined);
	const about = $derived(plain(detail?.description ?? ''));
	const runs = $derived(id ? (wf.runs[id] ?? []) : []);
	const changed = $derived(id ? (wf.changed[id] ?? []) : []);
	let enabled = $state(true);
	let running = $state<'idle' | 'running' | 'done' | 'failed'>('idle');
	let line = $state<string | null>(null);
	let saving = false;

	/** No server signal names an edited workflow, so the open page looks again this often. */
	const REFRESH_MS = 5000;

	$effect(() => {
		void wf.generation;
		if (id) void untrack(() => loadOne(id));
	});
	$effect(() => {
		const open = id;
		if (!open) return;
		let busy = false;
		const timer = setInterval(async () => {
			if (busy || saving || running === 'running' || document.visibilityState !== 'visible') return;
			busy = true;
			await refreshOne(open);
			busy = false;
		}, REFRESH_MS);
		return () => clearInterval(timer);
	});
	$effect(() => {
		if (detail) enabled = detail.enabled;
	});

	/** Pages of older chats looked through for the chats of the runs. */
	const OLDER_PAGES = 5;
	let pages = 0;
	/** The timeline lists every chat that can be opened, the older ones page by page. */
	$effect(() => {
		if (nav.workflowTab !== 'runs' || !timeline.ready || timeline.complete || timeline.loadingOlder || pages >= OLDER_PAGES) return;
		const missing = runs.some((r) => {
			const chat = chatOfRun(r);
			return chat && !timelineCard(chat);
		});
		if (!missing) return;
		pages += 1;
		void untrack(() => loadOlder({ auto: true }));
	});

	let list = $state<HTMLElement>();
	/** A link named one run: it is brought into sight, once. */
	$effect(() => {
		const asked = runPlace.id;
		if (!asked || !list || !runs.some((r) => r.id === asked)) return;
		runPlace.id = '';
		void tick().then(() => list?.querySelector(`[data-run-id="${CSS.escape(asked)}"]`)?.scrollIntoView({ block: 'nearest' }));
	});

	async function toggle(e: Event): Promise<void> {
		if (!id) return;
		const next = (e.currentTarget as HTMLInputElement).checked;
		enabled = next;
		line = null;
		saving = true;
		const saved = await setEnabled(id, next);
		saving = false;
		if (!saved) {
			enabled = !next;
			line = wf.error;
		}
	}

	async function run(): Promise<void> {
		if (!id || running === 'running') return;
		running = 'running';
		line = null;
		const result = await runNow(id, () => {});
		if (!result) {
			running = 'failed';
			line = wf.error;
		} else {
			// One that still works, or waits, is neither finished nor failed.
			const state = runState(result);
			running = state === 'running' ? 'idle' : state;
			if (state === 'failed') line = S.notDone;
		}
		setTimeout(() => (running = 'idle'), 4000);
	}

	function setTab(tab: 'steps' | 'runs'): void {
		go({ workflowTab: tab }, { remember: false });
	}
</script>

{#snippet symbol()}
	{#if detail}
		<span class="pic"><ProjectIcon icon={workflowIcon(detail.title, detail.icon, detail.graph)} category={detail.category} /></span>
	{/if}
{/snippet}

<div class="root" data-testid="tl-workflow" data-workflow-id={id}>
	<div class="sc">
		<div class="in">
			{#if id && wf.error && !detail}<p class="err" role="alert">{wf.error}</p>{/if}
			{#if detail}
				<div class="wfh">
					{@render symbol()}
					<div>
						<h1>{spoken(detail.title)}</h1>
						{#if about}<p>{about}</p>{/if}
					</div>
				</div>
				<div class="acts2">
					<button
						class="b1"
						style:--run={RUN_NOW}
						onclick={run}
						data-testid="tl-workflow-run-now"
						disabled={running === 'running'}
					>
						<Glyph name="pl" size={19} />{running === 'running'
							? S.running
							: running === 'done'
								? S.finished
								: running === 'failed'
									? S.failed
									: S.runNow}
					</button>
					<label class="ona">
						<input
							type="checkbox"
							data-testid="tl-workflow-switch"
							checked={enabled}
							onchange={toggle}
						/>
						<span>{enabled ? S.on : S.off}</span>
					</label>
				</div>
				{#if line}<p class="err" role="alert" data-testid="tl-workflow-error">{line}</p>{/if}
				<div class="seg2 w2">
					<button
						onclick={() => setTab('steps')}
						data-testid="tl-workflow-tab-steps"
						aria-pressed={nav.workflowTab === 'steps'}>{S.steps}</button
					>
					<button
						onclick={() => setTab('runs')}
						data-testid="tl-workflow-tab-runs"
						aria-pressed={nav.workflowTab === 'runs'}>{S.runs}</button
					>
				</div>
				{#if nav.workflowTab === 'runs'}
					{#if runs.length === 0}<p class="note">{S.noRuns}</p>{/if}
					<div class="g" bind:this={list}>
						{#each runs as r (r.id)}
							{@const st = runState(r)}
							{@const card = timelineCard(chatOfRun(r) ?? '')}
							{@const note = runNote(r)}
							<button
								class="c"
								onclick={() => card && openCard(card.id, screenOf(card))}
								data-testid="tl-workflow-run"
								data-run-id={r.id}
								disabled={!card}
							>
								{#if card}<CardPic {card} />{:else}{@render symbol()}{/if}
								<span class="t">
									<div><h3>{runLabel(r)}</h3></div>
									{#if st === 'done'}
										<span class="tick"><Glyph name="ck" size={13} width={3.2} /></span>
									{:else if st === 'running'}
										<span class="dots"><i></i><i></i><i></i></span>
									{/if}
								</span>
								{#if note}
									<span class="fail" style:color={st === 'failed' ? 'var(--askt)' : undefined}>{note}</span>
								{/if}
							</button>
						{/each}
					</div>
				{:else if detail.graph}
					<div class="sts">
						<Chain
							workflowId={detail.id}
							graph={detail.graph}
							startId={detail.graph.trigger_node_id}
							{changed}
						/>
					</div>
				{/if}
			{:else if !id}
				<p class="err" role="alert" data-testid="tl-workflow-none">{S.notFound}</p>
			{:else if !wf.error}
				<p class="note">{S.loading}</p>
			{/if}
		</div>
	</div>
</div>

<style>
	.root {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
	}
	.sc {
		flex: 1;
		overflow-y: auto;
		scrollbar-width: none;
		overscroll-behavior: contain;
		position: relative;
		touch-action: pan-y;
		-webkit-mask: linear-gradient(transparent, black 14px, black calc(100% - 34px), transparent);
		mask: linear-gradient(transparent, black 14px, black calc(100% - 34px), transparent);
	}
	.sc::-webkit-scrollbar {
		display: none;
	}
	.wfh {
		display: flex;
		gap: 16px;
		align-items: center;
		padding: 12px 0 2px;
	}
	.pic {
		display: grid;
		place-items: center;
		width: 118px;
		aspect-ratio: 1.6;
		border-radius: 16px;
		background: var(--btn);
		box-shadow: inset 0 0 0 1px rgba(20, 25, 50, 0.08);
		flex: none;
		--pi-size: 40px;
		--pi-radius: 12px;
	}
	.wfh > div {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	h1 {
		color: var(--ink);
		font-size: 23px;
		font-weight: 700;
		line-height: 1.15;
	}
	.wfh p {
		color: var(--mut);
		font-size: 15px;
		margin-top: 4px;
	}
	.acts2 {
		display: flex;
		gap: 9px;
		margin-top: 13px;
		align-items: center;
	}
	.acts2 button {
		height: 46px;
		border-radius: 23px;
		padding: 0 20px 0 15px;
		display: flex;
		gap: 8px;
		align-items: center;
		background: var(--btn);
		color: var(--bi);
		font-weight: 600;
		font-size: 15px;
	}
	.acts2 .b1 {
		background: var(--run);
		color: white;
	}
	.acts2 .b1:disabled {
		opacity: 0.75;
	}
	.ona {
		margin-left: auto;
		display: flex;
		gap: 9px;
		align-items: center;
		font-weight: 600;
		flex-direction: row-reverse;
	}
	.ona input {
		appearance: none;
		width: 52px;
		height: 31px;
		border-radius: 16px;
		background: var(--main-a);
		position: relative;
		margin: 0;
	}
	.ona input::after {
		content: '';
		position: absolute;
		left: 24px;
		top: 3px;
		width: 25px;
		height: 25px;
		border-radius: 50%;
		background: white;
	}
	.ona input:not(:checked) {
		background: var(--line);
	}
	.ona input:not(:checked)::after {
		left: 3px;
	}
	.seg2 {
		display: flex;
		background: var(--btn);
		border-radius: 22px;
		padding: 4px;
	}
	.w2 {
		margin-top: 18px;
	}
	.seg2 button {
		flex: 1;
		height: 40px;
		border-radius: 19px;
		text-align: center;
		justify-content: center;
		font-weight: 600;
		font-size: 15px;
		color: var(--bi);
	}
	.seg2 [aria-pressed='true'] {
		background: var(--card);
		color: var(--ink);
		box-shadow: 0 2px 6px rgba(38, 52, 110, 0.16);
	}
	.sts {
		padding: 16px 0 10px;
	}
	:global(.tl-root.lap) .sts {
		max-width: 620px;
		margin: 0 auto;
	}
	.g {
		/* Pictures of one row stand at the same height, also when one card has a line more. */
		align-items: start;
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 18px 12px;
		padding-top: 16px;
	}
	:global(.tl-root.lap) .g {
		gap: 26px 24px;
	}
	.c {
		text-align: left;
		display: block;
		min-width: 0;
	}
	.c .pic {
		width: 100%;
	}
	.c:disabled {
		cursor: default;
		opacity: 1;
	}
	.t {
		display: flex;
		gap: 8px;
		align-items: center;
		margin-top: 8px;
	}
	.t > div {
		flex: 1;
	}
	h3 {
		color: var(--ink);
		font-size: 14.5px;
		font-weight: 500;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.tick {
		width: 20px;
		height: 20px;
		border-radius: 50%;
		background: var(--okb);
		color: var(--ok);
		display: grid;
		place-items: center;
		flex: none;
	}
	.dots {
		display: inline-flex;
		gap: 3px;
		width: 26px;
		justify-content: center;
		flex: none;
	}
	.dots i {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--main-a);
		animation: b 1.2s infinite;
	}
	.dots i:nth-child(2) {
		animation-delay: 0.18s;
	}
	.dots i:nth-child(3) {
		animation-delay: 0.36s;
	}
	@keyframes b {
		0%,
		60%,
		100% {
			transform: translateY(0);
		}
		30% {
			transform: translateY(-4px);
		}
	}
	.fail {
		color: var(--mut);
		display: block;
		margin-top: 6px;
		font-size: 13px;
	}
	.err {
		color: var(--askt);
		padding: 8px 2px;
	}
	.note {
		color: var(--mut);
		padding: 12px 2px;
	}
</style>
