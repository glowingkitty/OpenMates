<!--
  EmbedLeaf: one project file drawn by the EXISTING Projects file preview (ProjectBrowserItem,
  which resolves the shared embed preview registry), fitted into a picture box of the new look.
  Owner rule: files reuse the Projects file/embed preview, never a new file container. The preview
  is laid out at its own width and scaled down to the box, so it looks like a picture of the file.
  `interactive=false` (mosaics, folder tiles) makes it a picture only; taps go to the parent.
-->
<script lang="ts">
	import ProjectBrowserItem from '@openmates/ui/src/components/projects/ProjectBrowserItem.svelte';
	import type { ProjectItemViewModel, ProjectViewModel } from '@openmates/ui/src/services/projectService';
	import { readEncryptedProjectFile } from '@openmates/ui/src/services/projectService';
	import { openFile } from './fileOverlay.svelte';

	let {
		item,
		project,
		interactive = true
	}: { item: ProjectItemViewModel; project: ProjectViewModel; interactive?: boolean } = $props();

	/** Width the existing tile preview is designed for (UnifiedEmbedPreview tile). */
	const BASE = 300;
	let width = $state(0);
	const scale = $derived(width > 0 ? width / BASE : 1);

	// Same loader the Projects page uses: the file head is read with the Project key.
	async function loadProjectEmbed(entry: ProjectItemViewModel) {
		if (entry.item_type !== 'embed') return null;
		const head = await readEncryptedProjectFile(project, entry.target_id, { teamId: project.teamId });
		const type = String(head.content.type || entry.metadata.embed_type || 'code');
		return {
			embedData: {
				embed_id: entry.target_id,
				type,
				status: 'finished',
				content: JSON.stringify(head.content),
				version_number: head.revision
			},
			decodedContent: { ...head.content, type }
		};
	}
</script>

<span class="leaf" class:still={!interactive} bind:clientWidth={width} data-testid="tl-file-leaf">
	<span class="inner" style:width="{BASE}px" style:transform="scale({scale})">
		<ProjectBrowserItem
			{item}
			viewMode="tile"
			projectId={project.project_id}
			teamId={project.teamId}
			{loadProjectEmbed}
			onOpenFullscreen={openFile}
		/>
	</span>
</span>

<style>
	.leaf {
		display: block;
		position: absolute;
		inset: 0;
		overflow: hidden;
	}
	.inner {
		display: block;
		transform-origin: 0 0;
	}
	.still {
		pointer-events: none;
	}
</style>
