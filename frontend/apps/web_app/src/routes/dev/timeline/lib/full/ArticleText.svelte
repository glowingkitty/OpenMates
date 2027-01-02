<!--
  ArticleText: what stands on the page of a Wikipedia article below its short description (design
  "Search and read: what opens", Wikipedia article): the first paragraph, the source with its
  licence, questions for the chat, the interest to save, and the related articles.
-->
<script lang="ts">
	import { text } from '@repo/ui';
	import type { Content } from '../pictures/results/fields';
	import StepTile from '../chat/StepTile.svelte';
	import { askLogin } from '../shell/session.svelte';
	import { visitor } from '../shell/visitor.svelte';
	import { showToast } from '../input/inputState.svelte';
	import type { Article } from './article.svelte';
	import { S } from './strings';

	let { content }: { content: Content; used: string } = $props();

	const article = $derived(content.article as Article);
	const t = (key: string): string => $text(`embeds.wiki.${key}`);

	const login = (): void => (visitor.here ? askLogin() : showToast(S.signInFirst, true));
</script>

{#if article.state === 'loading'}
	<div class="wait" role="status" aria-label={t('loading')} data-testid="tl-article-loading"><i></i><i></i><i></i></div>
{:else if article.state === 'missing'}
	<p class="rdt" role="alert" data-testid="tl-article-missing">{t('article_not_found')}</p>
{:else}
	{#if article.words}<p class="rdt" data-testid="tl-article-text">{article.words}</p>{/if}
	<p class="small" data-testid="tl-article-source">{t('source_attribution')}</p>

	{#if !article.signedIn}
		<div class="fu"><button onclick={login} data-testid="tl-article-login">{t('login_learning')}</button></div>
	{:else}
		{#if article.guide?.questions.length && article.asks}
			<h2>{t('questions')}</h2>
			<div class="fu" data-testid="tl-article-questions">
				{#each article.guide.questions as question (question)}
					<button disabled={!!article.busy} onclick={() => article.ask(question)} data-testid="tl-article-question">{question}</button>
				{/each}
			</div>
		{:else if article.guideFailed}
			<p class="small gap" role="status">{t('guide_error')}</p>
			<div class="fu"><button onclick={() => article.loadGuide()} data-testid="tl-article-retry">{t('retry_questions')}</button></div>
		{/if}
		{#if article.failed === 'question'}<p class="bad" role="alert">{t('question_error')}</p>{/if}

		{#if article.guide?.related_articles.length}
			<h2>{t('related_articles')}</h2>
			<div class="near" data-testid="tl-article-related">
				{#each article.guide.related_articles as a (`${a.language}:${a.canonical_title}`)}
					<button disabled={!!article.busy} onclick={() => article.related(a)} data-testid="tl-article-related-one">
						<span class="tile"><StepTile found={{ look: 'thing', title: a.title, detail: '', image: a.thumbnail_url ?? undefined, upright: false }} app="study" readable /></span>
						<b>{a.title}</b>
						{#if a.description}<small>{a.description}</small>{/if}
					</button>
				{/each}
			</div>
		{/if}

		<div class="fu keep">
			{#if article.saved}
				<p class="small" role="status" data-testid="tl-article-saved">{t('interest_saved')}</p>
			{:else}
				<button disabled={!!article.busy} onclick={() => article.save()} data-testid="tl-article-save">{t(article.busy === 'save' ? 'saving_interest' : 'save_interest')}</button>
			{/if}
		</div>
		{#if article.failed === 'save'}<p class="bad" role="alert">{t('save_error')}</p>{/if}
	{/if}
{/if}

<style>
	.rdt {
		font-size: 17px;
		font-weight: 400;
		line-height: 1.5;
		margin: 0 0 12px;
		color: var(--ink);
	}
	.small {
		font-size: 14px;
		color: var(--mut);
		margin: 0 0 12px;
	}
	.gap {
		margin-top: 20px;
	}
	.bad {
		font-size: 15px;
		color: var(--askt);
		margin: 10px 0 0;
	}
	h2 {
		font-size: 18px;
		font-weight: 600;
		margin: 20px 0 9px;
		color: var(--ink);
	}
	/* The questions look like the ones below an answer. */
	.fu {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.fu button {
		background: var(--btn);
		color: var(--bi);
		border-radius: 16px;
		padding: 8px 15px;
		min-height: 44px;
		font-size: 15px;
		font-weight: 500;
		text-align: left;
	}
	.keep {
		margin-top: 22px;
	}
	.keep .small {
		margin: 0;
	}
	button:disabled {
		opacity: 0.6;
	}
	.near {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 19px 13px;
		align-items: start;
	}
	.near button {
		display: block;
		min-width: 0;
		text-align: left;
		color: var(--ink);
	}
	.tile {
		display: block;
		aspect-ratio: 1.42;
		margin-bottom: 8px;
	}
	.tile > :global(*) {
		border-radius: 20px;
	}
	.near b,
	.near small {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.near b {
		font-size: 16px;
		font-weight: 600;
		line-height: 1.25;
	}
	.near small {
		font-size: 14px;
		color: var(--mut);
		margin-top: 2px;
	}
	.wait i {
		display: block;
		height: 14px;
		border-radius: 7px;
		background: var(--btn);
		margin: 6px 0 14px;
	}
	.wait i:last-child {
		width: 60%;
	}
</style>
