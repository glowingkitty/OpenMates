<!--
  ProjectsView: all projects as large pictures (prototype `projects()`, screens proj / L_proj).
  Each tile: a mosaic of the project's newest results (its newest files through the existing
  file preview, else the pictures of its chats), the project icon, name and state
  ("Needs you" / "N running" / "Quiet"). Two in a row on phone and laptop.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { go } from '../core/nav.svelte';
	import {
		contentsOf,
		latestFiles,
		loadAllContents,
		projectsData,
		startProjects
	} from '../data/projectContents.svelte';
	import EmbedLeaf from './EmbedLeaf.svelte';
	import ProjectIcon from '../core/ProjectIcon.svelte';
	import { chatPictures, projectStatus } from './projectStatus';
	import { S } from './strings';

	onMount(startProjects);

	$effect(() => {
		if (projectsData.items.length) void loadAllContents(projectsData.items);
	});
</script>

<div class="sc" data-testid="tl-projects">
	<div class="in">
		{#if projectsData.error}<p class="err" role="alert">{projectsData.error}</p>{/if}
		{#if projectsData.ready && projectsData.items.length === 0 && !projectsData.error}
			<p class="none">{S.noProjects}</p>
		{/if}
		<div class="g pg">
			{#each projectsData.items as project (project.project_id)}
				{@const contents = contentsOf(project.project_id)}
				{@const files = contents ? latestFiles(contents, 3) : []}
				{@const pics = files.length < 3 ? chatPictures(contents, 3 - files.length) : []}
				{@const status = projectStatus(contents)}
				<button
					class="o"
					onclick={() => go({ view: 'project', projectId: project.project_id, folderId: null })}
					data-testid="tl-project-tile"
					data-project-id={project.project_id}
				>
					{#if files.length + pics.length > 0}
						<span class="mos" class:one={files.length + pics.length < 3}>
							{#each files as file (file.project_item_id)}
								<i><EmbedLeaf item={file} {project} interactive={false} /></i>
							{/each}
							{#each pics as url (url)}
								<i style:background-image="url({url})"></i>
							{/each}
						</span>
					{:else}
						<span class="mos one blank"><ProjectIcon icon={project.icon} category={project.category} /></span>
					{/if}
					<span class="t">
						<ProjectIcon icon={project.icon} category={project.category} />
						<div>
							<h3>{project.name || 'Untitled project'}</h3>
							<p class:ask={status.ask}>{status.text}</p>
						</div>
					</span>
				</button>
			{/each}
		</div>
	</div>
</div>

<style>
	.sc {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		scrollbar-width: none;
		overscroll-behavior: contain;
		position: relative;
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
	}
	.g {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 18px 12px;
	}
	:global(.tl-root.lap) .g {
		gap: 26px 24px;
	}
	.o {
		background: var(--card);
		border-radius: 26px;
		box-shadow: var(--sh);
		padding: 9px;
		display: block;
		width: 100%;
		position: relative;
	}
	.mos {
		display: grid;
		grid-template-columns: 2fr 1fr;
		grid-template-rows: 1fr 1fr;
		gap: 4px;
		aspect-ratio: 1.45;
		border-radius: 18px;
		overflow: hidden;
	}
	.mos i {
		position: relative;
		display: block;
		overflow: hidden;
		background-size: cover;
		background-position: center;
		background-color: var(--btn);
	}
	.mos i:first-child {
		grid-row: span 2;
	}
	.mos.one {
		display: block;
	}
	.mos.one i {
		height: 100%;
	}
	.mos.one i:not(:first-child) {
		display: none;
	}
	.mos.blank {
		display: grid;
		place-items: center;
		background: var(--btn);
		--pi-size: 64px;
		--pi-radius: 18px;
	}
	.t {
		display: flex;
		align-items: center;
		margin-top: 8px;
		padding: 4px 6px 4px 8px;
		gap: 12px;
		--pi-size: 34px;
		--pi-radius: 10px;
	}
	.t > div {
		flex: 1;
	}
	h3 {
		font-size: 18px;
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	p {
		font-size: 14px;
		color: var(--mut);
	}
	p.ask {
		color: var(--askt);
		font-weight: 600;
	}
	.err {
		color: var(--askt);
		padding: 12px 2px;
	}
	.none {
		color: var(--mut);
		padding: 22px 2px;
	}
</style>
