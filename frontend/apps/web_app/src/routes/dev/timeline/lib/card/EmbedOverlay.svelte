<!--
  EmbedOverlay: a result or an embed in the chat, tapped to see all of it. The existing embed
  previews announce the tap as the document event "embedfullscreen" (pictures, PDFs and
  recordings with their own events, ../full/mediaViews.ts); the existing full view for that type is shown in the common full screen frame (../full/FullFrame.svelte), growing out
  of what was tapped, and closes back to it.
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
	import FullFrame from '../full/FullFrame.svelte';
	import { watchMedia, type OpenView } from '../full/mediaViews';
	import { watchPresses } from '../full/origin';
	import { watchResultTaps } from '../full/tapResult';
	import { showToast } from '../input/inputState.svelte';
	import { S } from './strings';

	let {
		title,
		icon,
		onReport
	}: {
		/** The card's title, until the view names itself. */
		title: string;
		icon: { icon?: string | null; category?: string | null } | null;
		onReport?: () => void;
	} = $props();

	let shown = $state.raw<OpenView | null>(null);
	let frame = $state<FullFrame>();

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
			shown = {
				embedId,
				load: () => loadFullscreenComponent(key),
				props: { data: { decodedContent: content, attrs: detail.attrs, embedData: detail.embedData ?? embed ?? undefined } }
			};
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
		const stopPresses = watchPresses();
		const stopTaps = watchResultTaps();
		const stopMedia = watchMedia((view) => (shown = view));
		return () => {
			stopPresses();
			stopTaps();
			stopMedia();
			document.removeEventListener('embedfullscreen', onOpen);
		};
	});

	function done(): void {
		shown = null;
	}

	/** One step back inside the full view; true when there was one (Escape). */
	export function close(): boolean {
		if (!shown) return false;
		if (frame) frame.back();
		else done();
		return true;
	}
</script>

{#if shown}
	{@const s = shown}
	<FullFrame bind:this={frame} {title} {icon} {onReport} embedId={s.embedId} testId="tl-embed-full" onClose={done}>
		{#await s.load() then Full}
			{#if Full}
				<Full {...s.props} embedId={s.embedId || undefined} onClose={done} showChatButton={false} />
			{:else}
				<p role="alert">{S.openFailed}</p>
			{/if}
		{:catch error}
			<p role="alert">{S.openFailed}: {String(error)}</p>
		{/await}
	</FullFrame>
{/if}

<style>
	p {
		padding: 24px;
		color: var(--askt);
	}
</style>
