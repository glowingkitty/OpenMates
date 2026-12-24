<!--
  FileFullscreen: an opened project file, shown with the EXISTING embed fullscreen component
  for its type (same lookup as the Projects page). Closing returns to the folder or project.
  Leaving the project closes it, also while its view is still loading.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { closeFile, fileOverlay } from './fileOverlay.svelte';

	onDestroy(closeFile);
</script>

{#if fileOverlay.file}
	{@const { detail, content, View } = fileOverlay.file}
	<div class="ov" data-testid="tl-file-fullscreen">
		<View
			data={{ decodedContent: content, openInEditMode: detail.openInEditMode, attrs: detail.attrs, embedData: detail.embedData }}
			embedId={detail.embedId || ''}
			projectId={detail.projectId}
			teamId={detail.teamId}
			onClose={closeFile}
			showChatButton={false}
		/>
	</div>
{/if}

<style>
	.ov {
		position: fixed;
		inset: 0;
		z-index: 60;
		background: var(--bg);
		overflow: auto;
	}
</style>
