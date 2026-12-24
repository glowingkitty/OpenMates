<!--
  TasksView: the task board of the timeline interface (prototype `tasks()`): three columns
  To do / Doing / Done, swiped sideways on a phone, all three side by side on a laptop.
  To do = backlog + todo + blocked, Doing = in progress, Done = done (today, or all).
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { workflowIcon } from '@openmates/ui/src/components/workflows/workflowBuilder';
	import Glyph from '../core/Glyph.svelte';
	import { go } from '../core/nav.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { tasksData, startTasks, columnOf, projectOf, taskPicture, titleOf, workflowOf, updatedOf, type TaskColumn } from '../data/tasks.svelte';
	import { loadAll, wf } from '../data/workflows.svelte';
	import { doneColumn, hasNoTasks } from './board';
	import { S, dueWords } from './strings';

	let showAll = $state(false);

	$effect(() => startTasks());
	// Runs on the board take their name and icon from the workflow list.
	$effect(() => {
		void wf.generation;
		void untrack(() => loadAll());
	});

	const todo = $derived(tasksData.items.filter((t) => columnOf(t) === 'todo'));
	const doing = $derived(tasksData.items.filter((t) => columnOf(t) === 'doing'));
	const doneAll = $derived(tasksData.items.filter((t) => columnOf(t) === 'done'));
	const done = $derived(doneColumn(doneAll, showAll, updatedOf));

	const columns = $derived([
		{ key: 'todo' as TaskColumn, title: S.todo, list: todo },
		{ key: 'doing' as TaskColumn, title: S.doing, list: doing },
		{ key: 'done' as TaskColumn, title: done.showsAll ? S.done : S.doneToday, list: done.list }
	]);
</script>

<div class="tl-tasks" data-testid="tl-tasks">
	{#if tasksData.error}
		<p class="err" role="alert" data-testid="tl-tasks-error">{tasksData.error}</p>
	{/if}
	{#if tasksData.ready && !tasksData.error && hasNoTasks(todo, doing, doneAll)}
		<p class="none" data-testid="tl-tasks-none">{S.noTasks}</p>
	{/if}
	<div class="kb">
		{#each columns as col (col.key)}
			<section class:dn={col.key === 'done'} data-testid={`tl-task-column-${col.key}`}>
				<h2>{col.title}<em class:unknown={!tasksData.ready}>{col.list.length}</em></h2>
				<div class="kl">
					{#if !tasksData.ready && !tasksData.error}
						<!-- Empty cards of the final size: the columns are not empty, they are still loading. -->
						{#each [0, 1] as n (n)}
							{@const says = n === 0 && col.key === 'todo'}
							<div class="tk ghost" role={says ? 'status' : undefined} aria-label={says ? S.loading : undefined} aria-hidden={says ? undefined : 'true'} data-testid={says ? 'tl-tasks-loading' : undefined}>
								<i class="gp"></i><span class="kt"><i class="gi"></i><span class="tx"><b>&nbsp;</b></span></span>
							</div>
						{/each}
					{/if}
					{#each col.list as t (t.task_id)}
						{@const pic = taskPicture(t)}
						{@const proj = projectOf(t)}
						{@const flow = workflowOf(t)}
						{@const small = t.status === 'blocked' ? S.needsYou : dueWords(t.dueAt)}
						<button
							class="tk"
							onclick={() => go({ view: 'task', taskId: t.task_id })}
							data-testid="tl-task-card"
							data-task-id={t.task_id}
						>
							{#if pic}<span class="pic" style:background-image={`url(${pic})`}></span>{/if}
							<span class="kt">
								{#if proj}<ProjectIcon icon={proj.icon} category={proj.category} />
								{:else if flow}<ProjectIcon icon={workflowIcon(flow.title, flow.icon)} category={flow.category} />{/if}
								<span class="tx">
									<b>{titleOf(t)}</b>
									{#if small}
										<small class:nu={t.status === 'blocked'}>{small}</small>
									{/if}
								</span>
								{#if col.key === 'doing'}
									<span class="dots"><i></i><i></i><i></i></span>
								{:else if col.key === 'done'}
									<span class="tick"><Glyph name="ck" size={13} width={3.2} /></span>
								{/if}
							</span>
						</button>
					{/each}
					{#if col.key === 'done' && done.hasEarlier}
						<button class="more1" data-testid="tl-tasks-show-earlier" onclick={() => (showAll = !done.showsAll)}>
							{done.showsAll ? S.onlyToday : S.showEarlier}
						</button>
					{/if}
				</div>
			</section>
		{/each}
	</div>
</div>

<style>
	.unknown { visibility: hidden; }
	.ghost { animation: wait 1.6s ease-in-out infinite; }
	.gp { display: block; aspect-ratio: 2.5; border-radius: 14px; background: var(--btn); }
	.gi { width: 26px; height: 26px; border-radius: 8px; background: var(--btn); flex: none; }
	.ghost b { border-radius: 8px; background: var(--btn); }
	@keyframes wait { 50% { opacity: 0.55; } }
	@media (prefers-reduced-motion: reduce) { .ghost { animation: none; } }
	.tl-tasks { display: flex; flex-direction: column; flex: 1; min-height: 0; }
	.err { color: var(--askt); padding: 8px 20px; font-size: 14px; }
	.none { color: var(--mut); padding: 8px 20px; }
	.kb {
		flex: 1; min-height: 0; display: flex; gap: 14px; overflow-x: auto; overflow-y: hidden;
		scroll-snap-type: x mandatory; scroll-padding: 0 18px; padding: 0 18px; scrollbar-width: none;
		touch-action: auto;
		-webkit-mask: linear-gradient(transparent, #000 14px, #000 calc(100% - 34px), transparent);
		mask: linear-gradient(transparent, #000 14px, #000 calc(100% - 34px), transparent);
	}
	.kb::-webkit-scrollbar { display: none; }
	section { flex: 0 0 298px; scroll-snap-align: start; display: flex; flex-direction: column; min-height: 0; }
	h2 { font-size: 18px; font-weight: 700; color: var(--ink); padding: 16px 4px 10px; display: flex; gap: 9px; align-items: center; margin: 0; }
	em { font-style: normal; font-size: 14px; font-weight: 600; color: var(--mut); background: var(--btn); border-radius: 11px; padding: 2px 9px; }
	.kl { overflow-y: auto; scrollbar-width: none; display: grid; gap: 11px; align-content: start; padding: 2px 3px 150px; flex: 1; }
	.tk {
		display: block; padding: 8px; margin: 0; border-radius: 20px; background: var(--card);
		box-shadow: 0 2px 10px rgba(38, 52, 110, 0.11); width: 100%; text-align: left;
	}
	.dn .tk { opacity: 0.6; }
	.pic {
		display: block; width: 100%; aspect-ratio: 2.5; border-radius: 14px; background-size: cover;
		background-position: center; position: relative; box-shadow: inset 0 0 0 1px rgba(20, 25, 50, 0.08);
	}
	.kt { display: flex; gap: 10px; align-items: center; padding: 9px 5px 4px; --pi-size: 26px; --pi-radius: 8px; }
	.kt .tx { flex: 1; min-width: 0; }
	.kt b { display: block; font-weight: 500; font-size: 15.5px; line-height: 1.25; }
	.kt small { font-size: 13.5px; color: var(--mut); }
	.kt .nu { font-weight: 600; color: var(--askt); }
	.tick { width: 20px; height: 20px; border-radius: 50%; background: var(--okb); color: var(--ok); display: grid; place-items: center; flex: none; }
	.dots { display: inline-flex; gap: 3px; }
	.dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--dot, var(--main-a)); animation: b 1.2s infinite; }
	.dots i:nth-child(2) { animation-delay: 0.18s; }
	.dots i:nth-child(3) { animation-delay: 0.36s; }
	@keyframes b { 0%, 60%, 100% { transform: translateY(0); opacity: 0.5; } 30% { transform: translateY(-4px); opacity: 1; } }
	.more1 { height: 46px; border-radius: 23px; background: var(--btn); color: var(--bi); font-weight: 600; font-size: 15px; text-align: center; justify-content: center; }
	/* Narrower than the board (upright iPad): the three columns share the width, none is cut off. */
	:global(.tl-root.lap) .kb { width: min(1080px, 100%); margin: 0 auto; overflow: hidden; }
	:global(.tl-root.lap) section { flex: 1; min-width: 0; }
	/* Starts where the first column's title starts. */
	:global(.tl-root.lap) .none { width: min(1080px, 100%); margin: 0 auto; padding: 8px 22px; }
</style>
