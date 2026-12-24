<!--
  "What it may do on its own" (area E, prototype own()). One real switch per kind of help the
  user decided once, then the fixed list of what it never does without a yes. Sources and
  rules: ./permissions.svelte.ts. The top bar ("On its own") is drawn by the shell.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { wf, loadAll, setEnabled } from '../data/workflows.svelte';
	import { whyOf } from '../workflows/words';
	import { own, loadCode, setCode } from './permissions.svelte';
	import { S } from './strings';
	import '../projects/projects.css';

	$effect(() => {
		void wf.generation;
		void untrack(loadAll);
	});
	onMount(() => void loadCode());

	/** Workflows that start by themselves; drafts and manual-only ones never act alone. */
	const runsAlone = $derived(
		wf.list.filter((w) => w.trigger_summary && w.trigger_summary !== 'draft' && w.trigger_summary !== 'manual_trigger')
	);
	const ready = $derived(wf.ready && own.codeReady);
	const error = $derived(wf.error ?? own.error);
	const none = $derived(ready && !error && runsAlone.length === 0 && own.code === null);

	async function flipWorkflow(id: string, input: HTMLInputElement): Promise<void> {
		const want = input.checked;
		if (!(await setEnabled(id, want))) input.checked = !want;
	}
	async function flipCode(input: HTMLInputElement): Promise<void> {
		const want = input.checked;
		if (!(await setCode(want))) input.checked = !want;
	}
</script>

<div class="tl-pj" data-testid="tl-own">
	<div class="in">
		<h2 class="big">{S.title}</h2>
		<p class="lead">{S.lead}</p>
		{#if none}
			<p class="lead" data-testid="tl-own-none">{S.nothing}</p>
		{:else if runsAlone.length || own.code !== null}
			<div class="ow">
				{#each runsAlone as w (w.id)}
					<label data-testid="tl-own-row" data-kind="workflow" data-workflow-id={w.id}>
						<span><b>{w.title}</b><small>{whyOf(w, wf.details[w.id]?.graph)}</small></span>
						<input
							type="checkbox"
							checked={w.enabled}
							onchange={(e) => flipWorkflow(w.id, e.currentTarget)}
							data-testid="tl-own-switch"
						/>
					</label>
				{/each}
				{#if own.code !== null}
					<label data-testid="tl-own-row" data-kind="code">
						<span><b>{S.code}</b><small>{S.codeSmall}</small></span>
						<input type="checkbox" checked={own.code === 'allowed'} onchange={(e) => flipCode(e.currentTarget)} data-testid="tl-own-switch" />
					</label>
				{/if}
			</div>
		{/if}
		<!-- Each source shows as soon as it answers; the cloud code answer can take 15 s. -->
		{#if !ready}<p class="lead" data-testid="tl-own-loading">{S.loading}</p>{/if}
		{#if error}<p class="err" role="alert" data-testid="tl-own-error">{error}</p>{/if}
		<h2>{S.never}</h2>
		<div class="ru" data-testid="tl-own-never">
			{#each S.neverList as line (line)}<div>{line}</div>{/each}
		</div>
	</div>
</div>

<style>
	.lead {
		color: var(--mut);
		margin-bottom: 14px;
	}
	.ow + .lead {
		margin-top: 14px;
	}
	.ow {
		background: var(--card);
		border-radius: 22px;
		box-shadow: inset 0 0 0 1px var(--line);
		padding: 4px 18px;
	}
	.ow label {
		display: flex;
		gap: 14px;
		align-items: center;
		padding: 13px 0;
		border-bottom: 1px solid var(--line);
	}
	.ow label:last-child {
		border: 0;
	}
	.ow span {
		flex: 1;
	}
	.ow b {
		display: block;
		font-weight: 600;
		font-size: 15.5px;
	}
	.ow small {
		font-size: 14px;
		color: var(--mut);
	}
	.ow input {
		--on: #4867cd;
		appearance: none;
		width: 52px;
		height: 31px;
		border-radius: 16px;
		background: var(--line);
		position: relative;
		margin: 0;
		flex: none;
		transition: 0.2s;
		cursor: pointer;
	}
	.ow input::after {
		content: '';
		position: absolute;
		left: 3px;
		top: 3px;
		width: 25px;
		height: 25px;
		border-radius: 50%;
		background: white;
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
		transition: 0.2s;
	}
	.ow input:checked {
		background: var(--on);
	}
	.ow input:checked::after {
		left: 24px;
	}
</style>
