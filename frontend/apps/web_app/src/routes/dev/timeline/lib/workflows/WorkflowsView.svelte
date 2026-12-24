<!--
  WorkflowsView: all workflows (prototype `workflows()`), real list from the workflow store.
  Picture choice: workflows have no real picture source, so each card shows a plain picture box
  with the workflow's own icon centred on the button colour. Tap opens the workflow.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { go } from '../core/nav.svelte';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { loadAll, wf } from '../data/workflows.svelte';
	import { S } from './strings';
	import { whyOf } from './words';
	import { workflowIcon } from '@openmates/ui/src/components/workflows/workflowBuilder';

	onMount(() => {
		void loadAll();
	});
</script>

<div class="root" data-testid="tl-workflows">
	<div class="sc">
		<div class="in">
			{#if wf.error}<p class="err" role="alert" data-testid="tl-workflows-error">{wf.error}</p>{/if}
			{#if !wf.ready}
				<p class="note">{S.loading}</p>
			{:else if wf.list.length === 0 && !wf.error}
				<p class="note">{S.noWorkflows}</p>
			{/if}
			<div class="g">
				{#each wf.list as w (w.id)}
					<button
						class="c"
						onclick={() => go({ view: 'workflow', workflowId: w.id })}
						data-testid="tl-workflow-card"
						data-workflow-id={w.id}
					>
						<span class="pic"
							><ProjectIcon icon={workflowIcon(w.title, w.icon, wf.details[w.id]?.graph)} category={w.category} /></span
						>
						<span class="t">
							<div><h3>{w.title}</h3></div>
							{#if w.enabled}<i class="onl">{S.on}</i>{:else}<i class="onl off">{S.off}</i>{/if}
						</span>
						<span class="why"
							><Glyph name="dt" size={14} width={2.2} />{whyOf(w, wf.details[w.id]?.graph)}</span
						>
					</button>
				{/each}
			</div>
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
	.in {
		padding: 14px 16px 150px;
		margin: 0 auto;
	}
	:global(.tl-root.lap) .in {
		width: 860px;
		padding-left: 0;
		padding-right: 0;
	}
	.g {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 18px 12px;
	}
	:global(.tl-root.lap) .g {
		gap: 26px 24px;
	}
	.c {
		text-align: left;
		display: block;
		min-width: 0;
	}
	.pic {
		display: grid;
		place-items: center;
		width: 100%;
		aspect-ratio: 1.6;
		border-radius: 16px;
		background: var(--btn);
		box-shadow: inset 0 0 0 1px rgba(20, 25, 50, 0.08);
		--pi-size: 44px;
		--pi-radius: 13px;
	}
	.t {
		display: flex;
		gap: 8px;
		align-items: center;
		margin-top: 8px;
	}
	.t > div {
		flex: 1;
		min-width: 0;
	}
	h3 {
		font-size: 14.5px;
		font-weight: 500;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.onl {
		font-style: normal;
		font-size: 13px;
		font-weight: 600;
		color: var(--ok);
		background: var(--okb);
		border-radius: 9px;
		padding: 2px 8px;
	}
	.onl.off {
		color: var(--mut);
		background: var(--btn);
	}
	.why {
		display: inline-flex;
		gap: 5px;
		align-items: center;
		margin-top: 7px;
		font-size: 13px;
		font-weight: 500;
		color: var(--bi);
		background: var(--btn);
		border-radius: 12px;
		padding: 4px 9px 4px 7px;
		white-space: nowrap;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.err {
		color: var(--askt);
		padding: 8px 2px;
	}
	.note {
		color: var(--mut);
		padding: 8px 2px;
	}
</style>
