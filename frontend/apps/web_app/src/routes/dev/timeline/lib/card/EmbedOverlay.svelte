<!--
  EmbedOverlay: a result or an embed in the chat, tapped to see all of it. The existing embed
  previews announce the tap as the document event "embedfullscreen"; the existing full view
  for that type is shown on top of the card and closes back to it.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { normalizeEmbedType } from '@openmates/ui/src/data/embedRegistry.generated';
	import type { EmbedFullscreenDispatchDetail } from '@openmates/ui/src/services/embedFullscreenController';
	import {
		hasFullscreenComponent,
		loadFullscreenComponent,
		resolveRegistryKey
	} from '@openmates/ui/src/services/embedFullscreenResolver';
	import { decodeToonContent, resolveEmbed } from '@openmates/ui/src/services/embedResolver';
	import { nav } from '../core/nav.svelte';
	import { showToast } from '../input/inputState.svelte';
	import { S } from './strings';

	interface Shown {
		embedId: string;
		key: string;
		content: Record<string, unknown>;
		detail: EmbedFullscreenDispatchDetail;
	}
	let shown = $state.raw<Shown | null>(null);

	async function show(detail: EmbedFullscreenDispatchDetail): Promise<void> {
		const embedId = String(detail.embedId ?? '').replace(/^embed:/, '');
		try {
			const embed = embedId ? await resolveEmbed(embedId) : null;
			const content =
				(detail.decodedContent as Record<string, unknown> | null | undefined) ??
				(embed ? await decodeToonContent(embed.content) : null) ??
				{};
			const key = resolveRegistryKey(normalizeEmbedType(detail.embedType || embed?.type || ''), content);
			if (!key || !hasFullscreenComponent(key)) return showToast(S.noFullView);
			shown = { embedId, key, content, detail: { ...detail, embedData: detail.embedData ?? embed ?? undefined } };
		} catch (error) {
			console.error('[timeline/card] opening the embed failed', error);
			showToast(S.openFailed, true);
		}
	}

	onMount(() => {
		const onOpen = (e: Event): void => {
			void show((e as CustomEvent<EmbedFullscreenDispatchDetail>).detail);
		};
		document.addEventListener('embedfullscreen', onOpen);
		return () => document.removeEventListener('embedfullscreen', onOpen);
	});

	/** Closes the full view first; true when there was one (Escape, back). */
	export function close(): boolean {
		if (!shown) return false;
		shown = null;
		return true;
	}
</script>

{#if shown}
	{@const s = shown}
	<div class="ov" data-testid="tl-embed-full" data-theme={nav.dark ? 'dark' : undefined}>
		{#await loadFullscreenComponent(s.key) then Full}
			{#if Full}
				<Full
					data={{ decodedContent: s.content, attrs: s.detail.attrs, embedData: s.detail.embedData }}
					embedId={s.embedId}
					onClose={close}
					showChatButton={false}
				/>
			{/if}
		{:catch error}
			<p role="alert">{S.openFailed}: {String(error)}</p>
		{/await}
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
	p {
		padding: 24px;
		color: var(--askt);
	}
</style>
