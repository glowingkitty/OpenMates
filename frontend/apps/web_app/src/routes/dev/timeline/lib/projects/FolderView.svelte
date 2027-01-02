<!--
  FolderView: "All files" of a project (nav.folderId null) or one folder (prototype `folder()`,
  screens folders / folder). Folders show what is in them (pictures of their newest files),
  loose files follow under "Not in a folder". Inside a folder: sub-folders, then the files,
  pictures first, names below. Files are drawn by the existing Projects file preview.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { go, nav } from '../core/nav.svelte';
	import { loadQuery } from '../shell/urlState';
	import {
		contentsOf,
		fileName,
		folderView,
		loadContents,
		projectById,
		projectsData,
		startProjects
	} from '../data/projectContents.svelte';
	import EmbedLeaf from './EmbedLeaf.svelte';
	import FileFullscreen from './FileFullscreen.svelte';
	import { S } from './strings';
	import './projects.css';

	onMount(startProjects);

	const project = $derived(projectById(nav.projectId));
	const entry = $derived(nav.projectId ? projectsData.contents[nav.projectId] : undefined);
	const contents = $derived(contentsOf(nav.projectId));
	const view = $derived(contents ? folderView(contents, nav.folderId) : null);

	$effect(() => {
		if (project) void loadContents(project);
	});

	// Deep link `folder=first`: opens the first folder once, when the contents are there.
	let openFirst = loadQuery.get('folder') === 'first' && nav.folderId === null;
	$effect(() => {
		if (!openFirst || !contents) return;
		openFirst = false;
		loadQuery.delete('folder');
		nav.folderId = view?.folders[0]?.key ?? null;
	});
</script>

<div class="tl-pj" data-testid="tl-folder" data-folder-id={nav.folderId ?? ''}>
	<div class="in">
		{#if projectsData.error}<p class="err" role="alert">{projectsData.error}</p>{/if}
		{#if entry?.status === 'error'}<p class="err" role="alert">{entry.message}</p>{/if}
		{#if projectsData.ready && !project}<p class="none">{S.unknownProject}</p>{/if}
		{#if project && view}
			<h2 class="big">{nav.folderId === null ? S.allFiles : view.name}</h2>
			{#if view.folders.length}
				<div class="g">
					{#each view.folders as folder (folder.key)}
						<button
							class="fo"
							onclick={() => go({ view: 'folder', projectId: project.project_id, folderId: folder.key })}
							data-testid="tl-folder-tile"
							data-folder-key={folder.key}
						>
							<span class="fm">
								{#each folder.files.slice(0, 3) as file (file.project_item_id)}
									<i><EmbedLeaf item={file} {project} interactive={false} /></i>
								{/each}
							</span>
							<b>{folder.name}</b>
							<small>{S.files(folder.count)}</small>
						</button>
					{/each}
				</div>
			{/if}
			{#if nav.folderId === null && view.files.length}<h2>{S.notInFolder}</h2>{/if}
			{#if view.files.length}
				<div class="g" class:pad={nav.folderId !== null && view.folders.length > 0}>
					{#each view.files as file (file.project_item_id)}
						<div class="c" data-testid="tl-folder-file">
							<span class="pic"><EmbedLeaf item={file} {project} /></span>
							<span class="t"><div><h3 class="fn">{fileName(file)}</h3></div></span>
						</div>
					{/each}
				</div>
			{/if}
			{#if view.folders.length === 0 && view.files.length === 0}
				<p class="none">{nav.folderId === null ? S.noFiles : S.emptyFolder}</p>
			{/if}
		{/if}
	</div>
</div>
<FileFullscreen />

<style>
	.fo {
		display: block;
		width: 100%;
	}
	.fm {
		display: grid;
		grid-template-columns: 1fr 1fr;
		grid-template-rows: 1fr 1fr;
		gap: 4px;
		aspect-ratio: 1.45;
		background: var(--btn);
		border-radius: 20px;
		padding: 10px;
		margin-bottom: 8px;
	}
	.fm i {
		position: relative;
		display: block;
		overflow: hidden;
		border-radius: 9px;
		background: var(--card);
	}
	.fm i:first-child {
		grid-row: span 2;
	}
	.fo b {
		display: block;
		font-weight: 600;
		font-size: 15.5px;
	}
	.fo small {
		color: var(--mut);
		font-size: 14px;
	}
	.fn {
		font-weight: 400 !important;
	}
	.pad {
		padding-top: 22px;
	}
</style>
