/**
 * A Wikipedia article behind an explained word: what the app already loads for it (photo, short
 * description, first paragraph, questions, related articles), the interest it can save, and the page
 * made of it. Nothing is asked for beyond the app's own two addresses, and the article is shown only
 * when its name is the word that was tapped, also after a redirect.
 */
import { get } from 'svelte/store';
import { locale } from 'svelte-i18n';
import { authStore, getApiEndpoint, text } from '@repo/ui';
import { findWikipediaStudyInterest, saveWikipediaStudyInterest } from '@openmates/ui/src/services/wikipediaStudyInterest';
import {
	wikipediaArticleIdentity,
	wikipediaNameMatches,
	type WikipediaArticleIdentity,
	type WikipediaLearningBundle,
	type WikipediaRelatedArticle
} from '@openmates/ui/src/utils/wikipediaLearning';
import type { OpenView } from './mediaViews';
import type { ResultPage } from './resultPages';
import ArticleText from './ArticleText.svelte';
import { S } from './strings';

/** What the word link in an answer announces when it is tapped. */
export interface ArticleLink {
	wikiTitle: string;
	displayText: string;
	language?: string | null;
	thumbnailUrl?: string | null;
	description?: string | null;
}

export interface ArticleHooks {
	/** Asks in the open chat; without a chat no questions are offered. */
	ask?: (words: string) => Promise<void>;
	/** The question is on its way: the page closes for the chat. */
	asked: () => void;
	open: (link: ArticleLink) => void;
}

interface Summary {
	language: string;
	title?: string;
	canonical_title?: string;
	description?: string;
	extract?: string;
	thumbnail_url?: string | null;
}

/** The way the app names an article inside a message. */
const mentionOf = (a: WikipediaArticleIdentity): string => `@wikipedia:${a.language}:${a.canonical_title.replaceAll(' ', '_')}`;

export class Article {
	state = $state<'loading' | 'ready' | 'missing'>('loading');
	/** Set once the name is checked; button, questions and interest are about exactly this one. */
	identity = $state.raw<WikipediaArticleIdentity | null>(null);
	title = $state('');
	line = $state('');
	image = $state('');
	words = $state('');
	guide = $state.raw<WikipediaLearningBundle | null>(null);
	guideFailed = $state(false);
	saved = $state(false);
	busy = $state<'question' | 'save' | null>(null);
	/** What did not work last, until the next try. */
	failed = $state<'question' | 'save' | null>(null);
	readonly signedIn = get(authStore).isAuthenticated;
	readonly #stop = new AbortController();
	readonly #link: ArticleLink;
	readonly #hooks: ArticleHooks;

	constructor(link: ArticleLink, hooks: ArticleHooks) {
		this.#link = link;
		this.#hooks = hooks;
		this.title = link.displayText;
		this.line = link.description ?? '';
		this.image = link.thumbnailUrl ?? '';
	}

	get asks(): boolean {
		return !!this.#hooks.ask;
	}

	async #read<T>(address: string): Promise<T> {
		const response = await fetch(getApiEndpoint(address), {
			credentials: 'include',
			headers: { Accept: 'application/json' },
			signal: this.#stop.signal
		});
		if (!response.ok) throw new Error(`The article address answered ${response.status}`);
		return (await response.json()) as T;
	}

	async load(): Promise<void> {
		const query = new URLSearchParams({ title: this.#link.wikiTitle, language: this.#link.language || get(locale) || 'en' });
		try {
			const read = await this.#read<Summary>(`/v1/wikipedia/summary?${query}`);
			const title = read.title || read.canonical_title || '';
			if (!wikipediaNameMatches(this.#link.displayText, title)) throw new Error('The article has another name than the word');
			this.identity = wikipediaArticleIdentity(title, read.language);
			this.title = title;
			this.line = read.description || this.line;
			this.image = read.thumbnail_url || this.image;
			this.words = read.extract ?? '';
			this.saved = !!findWikipediaStudyInterest(this.identity);
			this.state = 'ready';
		} catch (error) {
			if (this.#stop.signal.aborted) return;
			console.error('[timeline/full] the article could not be shown', error);
			this.image = '';
			this.state = 'missing';
			return;
		}
		await this.loadGuide();
	}

	/** Questions and related articles belong to an account. */
	async loadGuide(): Promise<void> {
		const about = this.identity;
		if (!about || !this.signedIn) return;
		this.guideFailed = false;
		const query = new URLSearchParams({ title: about.canonical_title, language: about.language });
		try {
			const guide = await this.#read<WikipediaLearningBundle>(`/v1/wikipedia/learning?${query}`);
			const same = guide.language === about.language && wikipediaNameMatches(about.canonical_title, guide.canonical_title);
			if (!same || !Array.isArray(guide.questions) || !Array.isArray(guide.related_articles)) throw new Error('The questions belong to another article');
			this.guide = guide;
		} catch (error) {
			if (this.#stop.signal.aborted) return;
			console.error('[timeline/full] the questions could not be loaded', error);
			this.guideFailed = true;
		}
	}

	async #once(what: 'question' | 'save', run: () => Promise<void>): Promise<void> {
		if (this.busy) return;
		this.busy = what;
		this.failed = null;
		try {
			await run();
		} catch (error) {
			console.error(`[timeline/full] the ${what} of the article did not work`, error);
			this.failed = what;
		} finally {
			this.busy = null;
		}
	}

	ask(question: string): Promise<void> {
		return this.#once('question', async () => {
			const { ask } = this.#hooks;
			if (!this.identity || !ask) return;
			await ask(`${mentionOf(this.identity)} ${question}`);
			this.#hooks.asked();
		});
	}

	save(): Promise<void> {
		return this.#once('save', async () => {
			if (!this.identity) return;
			await saveWikipediaStudyInterest(this.identity);
			this.saved = true;
		});
	}

	related(a: WikipediaRelatedArticle): void {
		this.#hooks.open({ wikiTitle: a.canonical_title, displayText: a.title, language: a.language, description: a.description, thumbnailUrl: a.thumbnail_url });
	}

	/** Ends what is still loading. */
	close(): void {
		this.#stop.abort();
	}

	get mention(): string | undefined {
		return this.identity ? mentionOf(this.identity) : undefined;
	}

	get page(): ResultPage {
		return {
			id: `${this.#link.language ?? ''}:${this.#link.wikiTitle}`,
			app: 'study',
			name: get(text)('embeds.wiki.wikipedia'),
			picture: { look: 'thing', title: this.title, detail: this.line, image: this.image || undefined, upright: false },
			title: this.title,
			source: this.line,
			facts: [],
			pen: this.identity ? 'text' : undefined,
			go: this.identity ? { label: S.openWikipedia, href: this.identity.source_url } : undefined,
			body: ArticleText,
			content: { article: this },
			used: ''
		};
	}
}

/** Listens for tapped words and shows each article in the frame; returns the function that stops. */
export function watchArticles(show: (view: OpenView) => void, ask: () => ArticleHooks['ask'], asked: () => void): () => void {
	let shown: Article | null = null;
	const open = (link: ArticleLink): void => {
		shown?.close();
		const article = (shown = new Article(link, { ask: ask(), asked, open }));
		void article.load();
		show({
			embedId: '',
			testId: 'tl-article',
			get page() {
				return article.page;
			},
			get mention() {
				return article.mention;
			}
		});
	};
	const onOpen = (e: Event): void => open((e as CustomEvent<ArticleLink>).detail);
	document.addEventListener('wikifullscreen', onOpen);
	return () => {
		shown?.close();
		document.removeEventListener('wikifullscreen', onOpen);
	};
}
