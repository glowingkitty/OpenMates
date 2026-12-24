<!--
  FileFullscreen: an opened project file, shown with the EXISTING embed fullscreen component
  for its type (same lookup as the Projects page). Closing returns to the folder or project.
-->
<script lang="ts">
	import { normalizeEmbedType } from '@openmates/ui/src/data/embedRegistry.generated';
	import {
		hasFullscreenComponent,
		loadFullscreenComponent,
		resolveRegistryKey
	} from '@openmates/ui/src/services/embedFullscreenResolver';
	import { closeFile, fileOverlay } from './fileOverlay.svelte';
	import NotBuilt from '../core/NotBuilt.svelte';

	const detail = $derived(fileOverlay.detail);
	const content = $derived(
		detail?.decodedContent && typeof detail.decodedContent === 'object'
			? (detail.decodedContent as Record<string, unknown>)
			: {}
	);
	const key = $derived(detail ? resolveRegistryKey(normalizeEmbedType(detail.embedType || ''), content) : null);
</script>

{#if detail}
	<div class="ov" data-testid="tl-file-fullscreen">
		{#if key && hasFullscreenComponent(key)}
			{#await loadFullscreenComponent(key) then Full}
				{#if Full}
					<Full
						data={{ decodedContent: content, openInEditMode: detail.openInEditMode, attrs: detail.attrs, embedData: detail.embedData }}
						embedId={detail.embedId || ''}
						projectId={detail.projectId}
						teamId={detail.teamId}
						onClose={closeFile}
						showChatButton={false}
					/>
				{/if}
			{:catch error}
				<p class="err" role="alert">This file could not be opened: {String(error)}</p>
			{/await}
		{:else}
			<NotBuilt what="Full view of this file type" />
			<button class="close" data-testid="tl-file-close" onclick={closeFile}>Close</button>
		{/if}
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
	.err {
		padding: 24px;
		color: var(--askt);
	}
	.close {
		margin: 0 16px;
		height: 46px;
		padding: 0 20px;
		border-radius: 23px;
		background: var(--btn);
		color: var(--bi);
		font-weight: 600;
	}
</style>
