<!--
  ProjectView: one project (prototype `project()`, screens project / L_project).
  Header with icon, name and description; "Latest files" (existing file previews) with
  "All files"; all chats of the project as small cards (timeline card state and picture);
  "Good to know": titles of the project's stored memories and rules, left out when there are none.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import Glyph from '../core/Glyph.svelte';
	import { go, nav, openCard } from '../core/nav.svelte';
	import {
		contentsOf,
		latestFiles,
		loadContents,
		loadGoodToKnow,
		projectById,
		projectChats,
		projectsData,
		startProjects,
		fileName
	} from '../data/projectContents.svelte';
	import { loadProjectChatPresentation } from '@openmates/ui/src/services/projectChatPreviewService';
	import EmbedLeaf from './EmbedLeaf.svelte';
	import FileFullscreen from './FileFullscreen.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { timelineCard } from './chatCards';
	import { S } from './strings';
	import './projects.css';

	onMount(startProjects);

	const project = $derived(projectById(nav.projectId));
	const entry = $derived(nav.projectId ? projectsData.contents[nav.projectId] : undefined);
	const contents = $derived(contentsOf(nav.projectId));
	const files = $derived(contents ? latestFiles(contents, 8) : []);
	const chats = $derived(contents ? projectChats(contents) : []);
	const rules = $derived(nav.projectId ? projectsData.goodToKnow[nav.projectId] : undefined);

	$effect(() => {
		if (project) void loadContents(project);
	});
	$effect(() => {
		if (project && contents) void loadGoodToKnow(project, contents);
	});

	/** Titles of chats the timeline does not know yet, read with the existing preview service. */
	let titles = $state<Record<string, string>>({});
	$effect(() => {
		for (const chat of chats) {
			const id = chat.target_id;
			if (timelineCard(id) || titles[id] !== undefined) continue;
			titles[id] = '';
			loadProjectChatPresentation(id).then(
				(p) => (titles[id] = p?.title ?? chat.displayName ?? ''),
				(error: unknown) => {
					console.error('[timeline/project] Chat title failed:', error);
					titles[id] = chat.displayName ?? '';
				}
			);
		}
	});
</script>

<div class="tl-pj" data-testid="tl-project">
	<div class="in">
		{#if projectsData.error}<p class="err" role="alert">{projectsData.error}</p>{/if}
		{#if projectsData.ready && !project}
			<p class="none">{S.unknownProject}</p>
		{:else if project}
			<div class="ph">
				<ProjectIcon icon={project.icon} category={project.category} />
				<div>
					<h1>{project.name || 'Untitled project'}</h1>
					{#if project.description}<p>{project.description}</p>{/if}
				</div>
			</div>

			{#if entry?.status === 'error'}<p class="err" role="alert">{entry.message}</p>{/if}

			<div class="hr">
				<h2>{S.latestFiles}</h2>
				<button
					onclick={() => go({ view: 'folder', projectId: project.project_id, folderId: null })}
					data-testid="tl-project-all-files"
				>{S.allFiles}</button>
			</div>
			{#if contents && files.length === 0}<p class="none">{S.noFiles}</p>{/if}
			<div class="files">
				{#each files as file (file.project_item_id)}
					<div class="fl" data-testid="tl-project-file">
						<span class="pic"><EmbedLeaf item={file} {project} /></span>
						<span class="nm">{fileName(file)}</span>
					</div>
				{/each}
			</div>

			<h2>{S.chats}</h2>
			{#if contents && chats.length === 0}<p class="none">{S.noChats}</p>{/if}
			<div class="g">
				{#each chats as chat (chat.project_item_id)}
					{@const card = timelineCard(chat.target_id)}
					<!-- Named only while nothing is open: a named card is painted over the opened chat. -->
					<button
						class="c"
						class:qn={card?.state === 'needs_you'}
						onclick={() => openCard(chat.target_id)}
						data-testid="tl-project-chat"
						data-chat-id={chat.target_id}
						style:view-transition-name={card && !nav.open ? `c-${card.id}` : undefined}
					>
						{#if card?.picture?.url}
							<span class="pic" style:background-image="url({card.picture.url})"></span>
						{:else}
							<span class="pic blank"><ProjectIcon icon={project.icon} category={project.category} /></span>
						{/if}
						<span class="t">
							<ProjectIcon icon={project.icon} category={project.category} />
							<div><h3>{card?.title ?? titles[chat.target_id] ?? ''}</h3></div>
							{#if card?.state === 'needs_you'}
								<span class="qm">?</span>
							{:else if card?.state === 'running'}
								<span class="dots"><i></i><i></i><i></i></span>
							{:else if card}
								<span class="tick"><Glyph name="ck" size={13} width={3.2} /></span>
							{/if}
						</span>
					</button>
				{/each}
			</div>

			{#if rules?.status === 'error'}<p class="err" role="alert">{rules.message}</p>{/if}
			{#if rules?.status === 'ready' && rules.value.length > 0}
				<div class="hr"><h2>{S.goodToKnow}</h2></div>
				<div class="ru" data-testid="tl-project-good-to-know">
					{#each rules.value as rule (rule)}<div>{rule}</div>{/each}
				</div>
			{/if}
		{/if}
	</div>
</div>
<FileFullscreen />

<style>
	.ph {
		display: flex;
		gap: 14px;
		align-items: center;
		padding: 14px 2px 4px;
		--pi-size: 52px;
		--pi-radius: 15px;
	}
	.ph h1 {
		color: var(--ink);
		font-size: 23px;
		font-weight: 700;
		line-height: 1.15;
	}
	.ph p {
		color: var(--mut);
	}
	.files {
		display: flex;
		gap: 10px;
		overflow-x: auto;
		scrollbar-width: none;
		margin-right: -16px;
		padding: 2px 16px 2px 0;
	}
	.fl {
		flex: none;
		width: 112px;
		font-size: 13px;
	}
	:global(.tl-root.lap) .fl {
		width: 150px;
	}
	.fl .pic {
		border-radius: 12px;
		margin-bottom: 5px;
	}
	.nm {
		display: block;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
</style>
