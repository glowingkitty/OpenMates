<!--
  FileFullscreen: an opened project file in the common full screen frame (../full/FullFrame.svelte),
  around the EXISTING embed fullscreen component for its type (same lookup as the Projects page).
  The frame has its own header, so the top bar steps back (shell/Shell.svelte). Closing returns to
  the folder or project. Leaving the project closes it, also while its view is still loading.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { nav } from '../core/nav.svelte';
	import { projectById } from '../data/projectContents.svelte';
	import FullFrame from '../full/FullFrame.svelte';
	import { closeFile, fileOverlay } from './fileOverlay.svelte';

	onDestroy(closeFile);

	const project = $derived(projectById(nav.projectId));
	let frame = $state<FullFrame>();
	/** Until the view names itself. */
	const nameOf = (content: Record<string, unknown>): string => String(content.filename || content.title || '');

	/** One step back; an editor inside the file has its own Escape. */
	function onKey(e: KeyboardEvent): void {
		if (e.key !== 'Escape' || !frame || nav.open || nav.typing || e.defaultPrevented) return;
		if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('input, textarea'))) return;
		e.preventDefault();
		frame.back();
	}
</script>

<svelte:window onkeydown={onKey} />

{#if fileOverlay.file}
	{@const { detail, content, View } = fileOverlay.file}
	<FullFrame
		bind:this={frame}
		title={nameOf(content)}
		icon={project ? { icon: project.icon, category: project.category } : null}
		embedId={detail.embedId || ''}
		testId="tl-file-fullscreen"
		onClose={closeFile}
	>
		<View
			data={{ decodedContent: content, openInEditMode: detail.openInEditMode, attrs: detail.attrs, embedData: detail.embedData }}
			embedId={detail.embedId || ''}
			projectId={detail.projectId}
			teamId={detail.teamId}
			onClose={closeFile}
			showChatButton={false}
		/>
	</FullFrame>
{/if}
