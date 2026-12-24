<!--
  ArticleOverlay: an explained word in an answer, tapped. The existing word link announces the
  tap as the document event "wikifullscreen"; the existing article view opens on top of the
  card and closes back to it. A question asked there goes into this card's chat, in the same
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
	import { nav } from '../core/nav.svelte';
	import { showToast } from '../input/inputState.svelte';
	import { sendToCard } from './api';
	import { S } from './strings';

	let { cardId, hasChat }: { cardId: string; hasChat: boolean } = $props();

	interface Article {
		wikiTitle: string;
		displayText: string;
		language?: string | null;
		wikidataId?: string | null;
		thumbnailUrl?: string | null;
		description?: string | null;
	}
	let shown = $state.raw<Article | null>(null);

	onMount(() => {
		const onOpen = (e: Event): void => {
			shown = (e as CustomEvent<Article>).detail;
		};
		document.addEventListener('wikifullscreen', onOpen);
		return () => document.removeEventListener('wikifullscreen', onOpen);
	});

	/** Closes the article first; true when there was one (Escape, back). */
	export function close(): boolean {
		if (!shown) return false;
		shown = null;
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
	<div class="ov" data-testid="tl-article" data-theme={nav.dark ? 'dark' : undefined}>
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
				onClose={close}
			/>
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
