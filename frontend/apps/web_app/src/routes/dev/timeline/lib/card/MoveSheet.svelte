<!--
  MoveSheet: "Move to a project" of an opened chat. Lists the account's real projects
  (data/projectList) and moves the chat with the current app's own function
  (chatProjectService.placeChatsInProject), which checks whether this chat may be moved.
-->
<script lang="ts">
	import type { Chat } from '@repo/ui';
	import { placeChatsInProject } from '@openmates/ui/src/services/chatProjectService';
	import Glyph from '../core/Glyph.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import type { ProjectRef } from '../core/types';
	import { loadProjects, projectIndex, projectList, projectOfChat } from '../data/projectList.svelte';
	import { showToast } from '../input/inputState.svelte';
	import Sheet from './Sheet.svelte';
	import { closeSheet } from './sheets.svelte';
	import { S } from './strings';

	let { chat }: { chat: Chat } = $props();

	let busy = $state<string | null>(null);
	let failed = $state(false);
	const current = $derived.by(() => {
		void projectIndex.version;
		return projectOfChat(chat.chat_id)?.id;
	});

	async function move(project: ProjectRef): Promise<void> {
		if (busy || project.id === current) return;
		busy = project.id;
		failed = false;
		try {
			await placeChatsInProject([chat], { projectId: project.id, folderId: null }, 'move');
			await loadProjects(true);
			closeSheet();
			showToast(S.moved(project.name));
		} catch (error) {
			console.error('[timeline/card] moving the chat failed', error);
			failed = true;
		} finally {
			busy = null;
		}
	}
</script>

<Sheet title={S.move} icon="fo" testid="tl-move">
	{#if projectList.error}
		<p role="alert">{projectList.error}</p>
	{:else if !projectList.ready}
		<p>{S.loading}</p>
	{:else if projectList.items.length === 0}
		<p>{S.noProjects}</p>
	{/if}
	{#if failed}
		<p role="alert" data-testid="tl-move-failed">{S.moveFailed}</p>
	{/if}
	{#each projectList.items as project (project.id)}
		<button
			class="row"
			aria-pressed={project.id === current}
			disabled={busy !== null}
			onclick={() => move(project)}
			data-testid="tl-move-project"
			data-project-id={project.id}
		>
			<ProjectIcon icon={project.icon} category={project.category} />
			<span>{project.name}</span>
			{#if project.id === current}<Glyph name="ck" size={20} />{/if}
		</button>
	{/each}
</Sheet>

<style>
	p {
		margin: 0;
		padding: 4px 4px 12px;
		color: var(--mut);
	}
	.row {
		display: flex;
		align-items: center;
		gap: 14px;
		width: 100%;
		min-height: 52px;
		padding: 8px 14px;
		border-radius: 17px;
		font-size: 17px;
		font-weight: 500;
		color: var(--ink);
	}
	.row:hover,
	.row[aria-pressed='true'] {
		background: var(--btn);
	}
	.row:disabled {
		opacity: 0.6;
	}
	.row span {
		flex: 1;
		overflow-wrap: anywhere;
	}
</style>
