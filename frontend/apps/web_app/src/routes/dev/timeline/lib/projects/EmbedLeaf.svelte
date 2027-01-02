<!--
  EmbedLeaf: the picture of one project file. Written files (code, documents, tables) are drawn like
  the answers on the timeline (filePicture.ts); pictures, PDFs and recordings are shown by the
  EXISTING Projects file preview (ProjectBrowserItem), laid out at its own width and scaled down to
  the box. Owner rule: files reuse these two, never a new file container.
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
	import type { DrawnPicture } from '../core/types';
	import { fileName } from '../data/projectContents.svelte';
	import DrawnPic from '../pictures/DrawnPic.svelte';
	import { calmly, near } from './calmReads';
	import { filePicture } from './filePicture';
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
	type Loaded = NonNullable<Awaited<ReturnType<typeof loadProjectEmbed>>>;
	/** The file drawn; null when the existing preview shows it, undefined until it is read. */
	let drawn = $state.raw<{ picture: DrawnPicture; file: Loaded } | null | undefined>();
	$effect(() => {
		if (!shown) return;
		const entry = item;
		let gone = false;
		void (async () => {
			let made: typeof drawn = null;
			try {
				const file = await loadProjectEmbed(entry);
				const picture =
					file &&
					(await filePicture({ id: entry.target_id, name: fileName(entry), type: file.decodedContent.type, content: file.decodedContent }, project.project_id));
				if (file && picture) made = { picture, file };
			} catch (error) {
				console.error('[timeline/projects] the picture of a file failed', error);
			}
			if (!gone) drawn = made;
		})();
		return () => (gone = true);
	});

	function open(file: Loaded): void {
		const { embedData, decodedContent } = file;
		void openFile({
			embedId: item.target_id,
			projectId: project.project_id,
			teamId: project.teamId,
			embedData,
			decodedContent,
			embedType: decodedContent.type,
			attrs: { type: decodedContent.type, contentRef: `embed:${item.target_id}`, status: embedData.status },
			hasChatContext: false
		});
	}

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
	{#if drawn && interactive}
		{@const { picture, file } = drawn}
		<button class="open" aria-label={fileName(item)} onclick={() => open(file)} data-testid="tl-file-open">
			<DrawnPic {picture} chat={item.target_id} />
		</button>
	{:else if drawn}
		<DrawnPic picture={drawn.picture} chat={item.target_id} />
	{:else if drawn === null}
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
	{/if}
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
	.open {
		position: absolute;
		inset: 0;
		width: 100%;
		border-radius: inherit;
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
