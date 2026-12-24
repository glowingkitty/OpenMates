<!--
  EmbedLeaf: one project file drawn by the EXISTING Projects file preview (ProjectBrowserItem,
  which resolves the shared embed preview registry), fitted into a picture box of the new look.
  Owner rule: files reuse the Projects file/embed preview, never a new file container. The preview
  is laid out at its own width and scaled down to the box, so it looks like a picture of the file.
  A preview is only built when it comes near the screen, and its file is read once (calmReads.ts).
  `interactive=false` (mosaics, folder tiles) makes it a picture only; taps go to the parent.
-->
<script lang="ts" module>
	import { readEncryptedProjectFile } from '@openmates/ui/src/services/projectService';
	import { registerWorkspaceCacheClear } from '@openmates/ui/src/services/workspaceCacheLifecycle';
	import { readOnce } from './calmReads';

	/** Shared by all previews: the same file can stand in a mosaic and in a list. */
	const fileOnce = readOnce<Awaited<ReturnType<typeof readEncryptedProjectFile>>>(30_000);
	// Nothing decrypted stays when the account, the team or the keys change.
	registerWorkspaceCacheClear(() => fileOnce.clear());
</script>

<script lang="ts">
	import ProjectBrowserItem from '@openmates/ui/src/components/projects/ProjectBrowserItem.svelte';
	import type { ProjectItemViewModel, ProjectViewModel } from '@openmates/ui/src/services/projectService';
	import { calmly, near } from './calmReads';
	import { openFile } from './fileOverlay.svelte';

	let {
		item,
		project,
		interactive = true
	}: { item: ProjectItemViewModel; project: ProjectViewModel; interactive?: boolean } = $props();

	/** Size the existing tile preview is designed for (UnifiedEmbedPreview tile). */
	const BASE = 300;
	const BASE_HEIGHT = 200;
	let shown = $state(false);
	let width = $state(0);
	let height = $state(0);
	/** Covers the box like a picture; what does not fit is cut at the right or bottom. */
	const scale = $derived(width > 0 ? Math.max(width / BASE, height / BASE_HEIGHT) : 1);

	// Same loader the Projects page uses: the file head is read with the Project key.
	async function loadProjectEmbed(entry: ProjectItemViewModel) {
		if (entry.item_type !== 'embed') return null;
		// A changed file has a new time and is read again.
		const key = `${project.project_id}:${entry.target_id}:${entry.encrypted.updated_at ?? ''}`;
		const head = await fileOnce(key, () =>
			calmly(() => readEncryptedProjectFile(project, entry.target_id, { teamId: project.teamId }))
		);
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

<span class="leaf" class:still={!interactive} bind:clientWidth={width} bind:clientHeight={height} use:near={() => (shown = true)} data-testid="tl-file-leaf">
	<span class="inner" style:width="{BASE}px" style:transform="scale({scale})">
		{#if shown}
			<ProjectBrowserItem
				{item}
				viewMode="tile"
				projectId={project.project_id}
				teamId={project.teamId}
				{loadProjectEmbed}
				onOpenFullscreen={openFile}
			/>
		{/if}
	</span>
</span>

<style>
	.leaf {
		display: block;
		position: absolute;
		inset: 0;
		overflow: hidden;
		border-radius: inherit;
		/* Mosaic boxes are <i> elements. */
		font-style: normal;
	}
	/* The picture's hairline edge lies above the preview, which would cover the box's own. */
	.leaf:not(.still)::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
		box-shadow: inset 0 0 0 1px rgba(20, 25, 50, 0.08);
		pointer-events: none;
	}
	.inner {
		display: block;
		transform-origin: 0 0;
	}
	/* The picture box has its own rounding; the preview's would leave holes in the corners. */
	.inner :global(.unified-embed-preview) {
		border-radius: 0;
		box-shadow: none;
	}
	.still {
		pointer-events: none;
	}
</style>
