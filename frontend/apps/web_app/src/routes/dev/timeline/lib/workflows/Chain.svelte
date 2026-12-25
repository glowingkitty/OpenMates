<!--
  Chain: the steps of a workflow from one node along the real edges (prototype steps list).
  "then" between steps; a check shows its branches side by side, a branch without a target
  reads "Nothing happens". Recursive for branch bodies; cycles are cut with `seen`.
-->
<script lang="ts">
	import type { WorkflowGraph } from '@repo/ui';
	import { isCheck } from '@openmates/ui/src/components/workflows/workflowBuilder';
	import Chain from './Chain.svelte';
	import Step from './Step.svelte';
	import { S } from './strings';
	import { branchesOf, nextAfter } from './words';

	let {
		workflowId,
		graph,
		startId,
		changed,
		seen = []
	}: {
		workflowId: string;
		graph: WorkflowGraph;
		startId: string | null;
		changed: string[];
		seen?: string[];
	} = $props();

	const rows = $derived.by(() => {
		const out: { id: string; branches: ReturnType<typeof branchesOf>; last: boolean }[] = [];
		const visited = new Set(seen);
		let id = startId;
		while (id && !visited.has(id)) {
			visited.add(id);
			const node = graph.nodes.find((n) => n.id === id);
			if (!node) break;
			const next = nextAfter(graph, node);
			out.push({
				id,
				branches: isCheck(node) ? branchesOf(graph, node) : [],
				last: !next || visited.has(next)
			});
			id = next;
		}
		return out;
	});
	const all = $derived([...seen, ...rows.map((r) => r.id)]);
</script>

{#each rows as row (row.id)}
	{@const node = graph.nodes.find((n) => n.id === row.id)}
	{#if node}
		<Step {workflowId} {node} changed={changed.includes(node.id)} />
		{#if row.branches.length}
			<div class="brs" data-testid="tl-workflow-ways" class:two={row.branches.length === 2}>
				{#each row.branches as b (b.key)}
					<div>
						<small>{b.label}</small>
						{#if b.to}
							<Chain {workflowId} {graph} startId={b.to} {changed} seen={all} />
						{:else}
							<span class="non">{S.nothing}</span>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
		{#if !row.last}<p class="then">{S.then}</p>{/if}
	{/if}
{/each}

<style>
	.then {
		text-align: center;
		font-size: 13.5px;
		color: var(--mut);
		padding: 7px 0;
	}
	.brs {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(0, 1fr));
		gap: 12px;
		padding-top: 4px;
	}
	.brs.two {
		grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
	}
	.brs > div {
		display: grid;
		gap: 0;
		align-content: start;
	}
	.brs > div > small {
		display: block;
		text-align: center;
		font-size: 13.5px;
		font-weight: 600;
		color: var(--bi);
		padding: 7px 0;
		overflow-wrap: anywhere;
	}
	.non {
		display: grid;
		place-items: center;
		height: 78px;
		border: 2px dashed var(--line);
		border-radius: 20px;
		font-size: 14px;
		color: var(--mut);
		text-align: center;
	}
</style>
