<!--
  TaskView: one task of the timeline interface (prototype `task()`): editable title, status
  segments, project and date, editable details and the task's chat. "Done means" is left out
  (user tasks have no such field). Workflow projections are read-only.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import {
		getUserTask,
		updateUserTask,
		completeUserTask,
		isWorkflowRunTaskProjectionViewModel,
		type UserTaskViewModel
	} from '@repo/ui';
	import { nav, openCard } from '../core/nav.svelte';
	import { screenOf } from '../core/screenOf';
	import { timelineCard } from '../projects/chatCards';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { tasksData, startTasks, reloadTasks, taskById, columnOf, projectOf, taskPicture, titleOf, type TaskColumn } from '../data/tasks.svelte';
	import { loadAll, wf } from '../data/workflows.svelte';
	import { S, dueWords } from './strings';

	let error = $state<string | null>(null);
	let titleEl = $state<HTMLElement>();
	let detailsEl = $state<HTMLElement>();

	$effect(() => startTasks());
	// A run takes its name from the workflow list.
	$effect(() => {
		void wf.generation;
		void untrack(() => loadAll());
	});

	const task = $derived(taskById(nav.taskId));
	const readOnly = $derived(task ? isWorkflowRunTaskProjectionViewModel(task) : true);
	const col = $derived(task ? columnOf(task) : 'todo');
	const proj = $derived(task ? projectOf(task) : undefined);
	const pic = $derived(task ? taskPicture(task) : undefined);
	const segments: { key: TaskColumn; label: string }[] = [
		{ key: 'todo', label: S.todo },
		{ key: 'doing', label: S.doing },
		{ key: 'done', label: S.done }
	];

	async function fresh(): Promise<UserTaskViewModel | undefined> {
		if (!nav.taskId || readOnly) return undefined;
		return getUserTask(nav.taskId);
	}

	async function save(what: string, run: (t: UserTaskViewModel) => Promise<unknown>): Promise<void> {
		try {
			const t = await fresh();
			if (!t) return;
			await run(t);
			error = null;
		} catch (err) {
			console.error(`[timeline/task] ${what}`, err);
			error = `${what}: ${err instanceof Error ? err.message : String(err)}`;
			await reloadTasks();
			if (titleEl && task) titleEl.textContent = task.title;
			if (detailsEl && task) detailsEl.textContent = task.description;
		}
	}

	function saveTitle(): void {
		const title = (titleEl?.textContent ?? '').trim();
		if (!task || title === task.title) return;
		if (!title) {
			if (titleEl) titleEl.textContent = task.title;
			return;
		}
		void save('Title could not be saved', (t) => updateUserTask(t, { title }));
	}

	function saveDetails(): void {
		// innerText keeps the line breaks typed by hand; the editor adds one trailing newline.
		const description = (detailsEl?.innerText ?? '').replace(/\r\n/g, '\n').replace(/\n$/, '');
		if (!task || description === (task.description ?? '').replace(/\n$/, '')) return;
		void save('Details could not be saved', (t) => updateUserTask(t, { description }));
	}

	function setStatus(key: TaskColumn): void {
		if (!task || key === col) return;
		void save('Status could not be saved', (t) =>
			key === 'done' ? completeUserTask(t) : updateUserTask(t, { status: key === 'doing' ? 'in_progress' : 'todo' })
		);
	}

	function enterBlurs(e: KeyboardEvent): void {
		if (e.key === 'Enter') {
			e.preventDefault();
			(e.currentTarget as HTMLElement).blur();
		}
	}
</script>

<div class="sc" data-testid="tl-task">
	<div class="in">
		{#if error}<p class="err" role="alert" data-testid="tl-task-error">{error}</p>{/if}
		{#if !task}
			{#if tasksData.ready}<p class="err" role="alert">Task not found</p>{/if}
		{:else}
			<div class="tp1">
				{#key task.task_id}
					<div
						class="ed1"
						bind:this={titleEl}
						contenteditable={readOnly ? 'false' : 'true'}
						role="textbox"
						tabindex="0"
						aria-label={S.title}
						data-testid="tl-task-title"
						onblur={saveTitle}
						onkeydown={enterBlurs}
					>{titleOf(task)}</div>
				{/key}
				<div class="seg2">
					{#each segments as s (s.key)}
						<button
							aria-pressed={s.key === col}
							disabled={readOnly}
							onclick={() => setStatus(s.key)}
							data-testid={`tl-task-status-${s.key}`}>{s.label}</button
						>
					{/each}
				</div>
				<dl>
					{#if proj}
						<dt>{S.project}</dt>
						<dd><ProjectIcon icon={proj.icon} category={proj.category} />{proj.name}</dd>
					{/if}
					<dt>{S.date}</dt>
					<dd>{dueWords(task.dueAt) || S.noDate}</dd>
				</dl>
				<h2>{S.details}</h2>
				{#key task.task_id}
					<div
						class="ed1 sm1"
						bind:this={detailsEl}
						contenteditable={readOnly ? 'false' : 'true'}
						role="textbox"
						tabindex="0"
						aria-multiline="true"
						aria-label={S.details}
						data-empty={S.noDetails}
						data-testid="tl-task-details"
						onblur={saveDetails}
					>{task.description}</div>
				{/key}
				{#if task.primaryChatId}
					{@const chatId = task.primaryChatId}
					<h2>{S.chat}</h2>
					<div class="g">
						<button class="c" data-testid="tl-task-chat" onclick={() => openCard(chatId, screenOf(timelineCard(chatId)))}>
							{#if pic}<span class="pic" style:background-image={`url(${pic})`}></span>{/if}
							<span class="t">
								{#if proj}<ProjectIcon icon={proj.icon} category={proj.category} />{/if}
								<div><h3>{task.title}</h3></div>
							</span>
						</button>
					</div>
				{/if}
			</div>
		{/if}
	</div>
</div>

<style>
	.sc {
		flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none; overscroll-behavior: contain; position: relative;
		-webkit-mask: linear-gradient(transparent, #000 14px, #000 calc(100% - 34px), transparent);
		mask: linear-gradient(transparent, #000 14px, #000 calc(100% - 34px), transparent);
	}
	.sc::-webkit-scrollbar { display: none; }
	.err { color: var(--askt); font-size: 14px; padding: 8px 2px; }
	.tp1 { display: grid; gap: 4px; }
	.ed1 { font-size: 24px; font-weight: 700; line-height: 1.2; padding: 12px 2px; outline-offset: 4px; border-radius: 8px; }
	.sm1 {
		font-size: 16px; font-weight: 400; line-height: 1.5; background: var(--card); border-radius: 18px;
		padding: 14px 16px; box-shadow: inset 0 0 0 1px var(--line); min-height: 52px; white-space: pre-wrap;
	}
	.sm1:empty::before { content: attr(data-empty); color: var(--mut); }
	.seg2 { display: flex; background: var(--btn); border-radius: 22px; padding: 4px; }
	.seg2 button { flex: 1; height: 40px; border-radius: 19px; text-align: center; justify-content: center; font-weight: 600; font-size: 15px; color: var(--bi); }
	.seg2 [aria-pressed='true'] { background: var(--card); color: var(--ink); box-shadow: 0 2px 6px rgba(38, 52, 110, 0.16); }
	dl { display: grid; grid-template-columns: 90px 1fr; gap: 10px; padding: 16px 4px 0; font-size: 16px; margin: 0; }
	dt { color: var(--mut); }
	dd { margin: 0; display: flex; gap: 9px; align-items: center; font-weight: 500; --pi-size: 26px; --pi-radius: 8px; }
	h2 { font-size: 14px; font-weight: 500; color: var(--mut); padding: 22px 2px 8px; margin: 0; }
	.g { display: grid; grid-template-columns: 1fr 1fr; gap: 18px 12px; }
	.c { display: block; text-align: left; background: var(--card); border-radius: 20px; padding: 8px; box-shadow: 0 2px 10px rgba(38, 52, 110, 0.11); }
	.c h3 { color: var(--ink); font-size: 15.5px; font-weight: 500; margin: 0; }
	.pic { display: block; width: 100%; aspect-ratio: 1.6; background-size: cover; background-position: center; border-radius: 16px; }
	.t { display: flex; gap: 8px; align-items: center; margin-top: 8px; --pi-size: 26px; --pi-radius: 8px; }
	:global(.tl-root.lap) .g { gap: 26px 24px; }
</style>
