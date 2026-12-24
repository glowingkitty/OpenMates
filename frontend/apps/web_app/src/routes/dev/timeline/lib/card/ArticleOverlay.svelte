<!--
  ArticleOverlay: an explained word in an answer, tapped. The existing word link announces the
  tap as the document event "wikifullscreen"; the existing article view opens in the common full
  screen frame and closes back to the card. A question asked there goes into this card's chat, in the same
  words the current app sends.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { authStore } from '@repo/ui';
	import {
		findWikipediaStudyInterest,
		saveWikipediaStudyInterest
	} from '@openmates/ui/src/services/wikipediaStudyInterest';
	import type { WikipediaArticleIdentity, WikipediaRelatedArticle } from '@openmates/ui/src/utils/wikipediaLearning';
	import FullFrame from '../full/FullFrame.svelte';
	import { showToast } from '../input/inputState.svelte';
	import { sendToCard } from './api';
	import { S } from './strings';

	let { cardId, hasChat, onReport }: { cardId: string; hasChat: boolean; onReport?: () => void } = $props();

	interface Article {
		wikiTitle: string;
		displayText: string;
		language?: string | null;
		wikidataId?: string | null;
		thumbnailUrl?: string | null;
		description?: string | null;
	}
	let shown = $state.raw<Article | null>(null);
	let frame = $state<FullFrame>();

	onMount(() => {
		const onOpen = (e: Event): void => {
			shown = (e as CustomEvent<Article>).detail;
		};
		document.addEventListener('wikifullscreen', onOpen);
		return () => document.removeEventListener('wikifullscreen', onOpen);
	});

	function done(): void {
		shown = null;
	}

	/** One step back inside the article; true when there was one (Escape). */
	export function close(): boolean {
		if (!shown) return false;
		if (frame) frame.back();
		else done();
		return true;
	}

	async function ask(question: string, article: WikipediaArticleIdentity): Promise<boolean> {
		try {
			await sendToCard(
				cardId,
				`@wikipedia:${article.language}:${article.canonical_title.replaceAll(' ', '_')} ${question}`
			);
			shown = null;
			return true;
		} catch (error) {
			console.error('[timeline/card] the question about the article was not sent', error);
			return false;
		}
	}

	function related(a: WikipediaRelatedArticle): void {
		shown = { wikiTitle: a.canonical_title, displayText: a.title, language: a.language, description: a.description };
	}
</script>

{#if shown}
	{@const a = shown}
	<FullFrame bind:this={frame} title={a.displayText} {onReport} testId="tl-article" onClose={done}>
		{#await import('@openmates/ui/src/components/embeds/wiki/WikipediaFullscreen.svelte') then { default: Full }}
			<Full
				wikiTitle={a.wikiTitle}
				displayText={a.displayText}
				language={a.language}
				wikidataId={a.wikidataId}
				thumbnailUrl={a.thumbnailUrl}
				description={a.description}
				isAuthenticated={get(authStore).isAuthenticated}
				hasChatContext={hasChat}
				onSendQuestion={ask}
				onSaveInterest={saveWikipediaStudyInterest}
				onFindInterest={findWikipediaStudyInterest}
				onOpenInterest={() => showToast(S.interestSaved)}
				onRelatedArticle={related}
				onAuthenticate={() => showToast(S.signInFirst, true)}
				onClose={done}
			/>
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
