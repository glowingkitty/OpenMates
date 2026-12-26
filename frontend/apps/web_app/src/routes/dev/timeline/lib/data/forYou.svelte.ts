/**
 * "For you" on the timeline (contract: data/forYou.svelte.ts): prepared things, then ideas to ask
 * (`ideas.svelte.ts`). Nothing prepares anything yet, so that part is empty.
 *
 * The account's daily inspirations stood here before; `INSPIRATIONS` brings them back. They come
 * from the existing store and loaders. An inspiration stores nothing until "Show me" is tapped;
 * `openForYou` then saves it as a real, encrypted chat through the existing service.
 *
 * The app's loader keeps its failures to itself and leaves its built-in ideas in the store. When
 * that is all there is, the server's list is asked here to name the reason, or, when it answers
 * by now, the loader runs once more.
 */
import { get } from 'svelte/store';
import { locale } from 'svelte-i18n';
import { chatDB, getApiEndpoint } from '@repo/ui';
import { loadDefaultInspirations } from '@repo/ui/demo_chats';
import {
	dailyInspirationStore,
	type DailyInspiration,
	type DailyInspirationState,
	type DailyInspirationVideo
} from '@openmates/ui/src/stores/dailyInspirationStore';
import { loadInspirationsFromAPI } from '@openmates/ui/src/services/dailyInspirationDB';
import { inspirationFollowUpSuggestions, saveInspirationChat } from '@openmates/ui/src/services/inspirationChatSave';
import { sendInspirationViewed } from '@openmates/ui/src/services/dailyInspirationViewed';
import { embedStore } from '@openmates/ui/src/services/embedStore';
import { createEmbedReferenceBlock } from '@openmates/ui/src/components/enter_message/services/urlMetadataService';
import { MAX_WIDTH_CONTENT_IMAGE, proxyImage } from '@openmates/ui/src/utils/imageProxy';
import type { TimelineCard } from '../core/types';
import { forYouCards, hasRealIdeas, refusedIdeas } from './forYouCards';
import { ideaPicture } from './ideaPictures.svelte';
import { ideas, startIdeas } from './ideas.svelte';
import { forYouList } from './ideasToAsk';

/** Whether the daily inspirations stand under "For you" too, before the ideas to ask. */
const INSPIRATIONS: boolean = false;

/** The server hands over today's personal ideas about 3 s after connecting; ask for the saved ones after that. */
const SAVED_AFTER_MS = 3500;

class ForYou {
	/** The inspirations are loaded, or not asked for. */
	loaded = $state(!INSPIRATIONS);
	ready: boolean = $derived(this.loaded && ideas.ready);
	state = $state.raw<DailyInspirationState>(get(dailyInspirationStore));
	loadError = $state<string | null>(null);
	openError = $state<string | null>(null);
	error: string | null = $derived([this.loadError, this.openError, ideas.error].filter(Boolean).join(' ') || null);
	inspirations: TimelineCard[] = $derived(
		INSPIRATIONS
			? forYouCards(this.state, (url) => proxyImage(url, MAX_WIDTH_CONTENT_IMAGE), (idea) => ideaPicture(idea, this.state.source))
			: []
	);
	cards: TimelineCard[] = $derived(forYouList(this.inspirations, ideas.cards, ideas.room));
}
export const forYou = new ForYou();

function reason(what: string, error: unknown): string {
	console.error(`[timeline for you] ${what}`, error);
	return `${what.replace(/ could not be loaded$/, '')} can't be loaded right now.`;
}

const loadGeneral = (): Promise<void> => loadDefaultInspirations({ allowIndexedDB: true, surface: 'chats' });

/** Second try after the loader ended without real ideas. Throws the reason; an empty list is no failure. */
async function loadGeneralAgain(): Promise<void> {
	const language = get(locale) || 'en';
	const res = await fetch(getApiEndpoint(`/v1/default-inspirations?lang=${language}`));
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const data = (await res.json()) as { inspirations?: DailyInspiration[] };
	const ideas = data.inspirations ?? [];
	const refused = refusedIdeas(ideas, language);
	if (refused) throw new Error(refused);
	if (ideas.length === 0) return;
	await loadGeneral();
	if (!hasRealIdeas(get(dailyInspirationStore))) throw new Error('the app did not take over the list of the server');
}

/** Starts everything that stands under "For you"; returns the stop function. */
export function startForYou(): () => void {
	const stops = [startIdeas(), ...(INSPIRATIONS ? [startInspirations()] : [])];
	return () => stops.forEach((end) => end());
}

let stop: (() => void) | null = null;

/** Starts listening and loads today's inspirations; returns the stop function. */
function startInspirations(): () => void {
	if (stop) return stop;
	let stopped = false;
	const unsubscribe = dailyInspirationStore.subscribe((s) => {
		forYou.state = s;
		if (hasRealIdeas(s)) forYou.loadError = null;
		if (s.isPersonalized) forYou.loaded = true;
	});
	const general = loadGeneral();
	const timer = setTimeout(async () => {
		try {
			await general;
			if (!get(dailyInspirationStore).isPersonalized) {
				const saved = await loadInspirationsFromAPI();
				if (saved.length > 0 && !get(dailyInspirationStore).isPersonalized) {
					dailyInspirationStore.setInspirations(saved, { personalized: true });
				}
			}
			if (!stopped && !hasRealIdeas(get(dailyInspirationStore))) await loadGeneralAgain();
		} catch (error) {
			const message = reason('Ideas could not be loaded', error);
			// Real ideas may have arrived while the server was asked.
			if (!stopped && !hasRealIdeas(get(dailyInspirationStore))) forYou.loadError = message;
		} finally {
			if (!stopped) forYou.loaded = true;
		}
	}, SAVED_AFTER_MS);
	stop = () => {
		stopped = true;
		clearTimeout(timer);
		unsubscribe();
		stop = null;
	};
	return stop;
}

/** Tell the server an idea was really on screen; it makes new ones only for people who look. */
export function seenForYou(sourceId: string): void {
	if (!INSPIRATIONS) return;
	void sendInspirationViewed(sourceId);
}

/** The video as an embed of this device, and the block that shows it in the chat's first message. */
async function videoBlock(video: DailyInspirationVideo, embedId: string, now: number): Promise<string> {
	const url = `https://www.youtube.com/watch?v=${video.youtube_id}`;
	const seconds = video.duration_seconds;
	// JSON is the readers' second format; the compact encoder is not a dependency of this app.
	const content = JSON.stringify({
		url,
		video_id: video.youtube_id,
		title: video.title || null,
		description: null,
		channel_name: video.channel_name || null,
		channel_id: null,
		channel_thumbnail: null,
		thumbnail: video.thumbnail_url || null,
		duration_seconds: seconds ?? null,
		duration_formatted: seconds == null ? null : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
		view_count: video.view_count ?? null,
		like_count: null,
		published_at: video.published_at || null,
		fetched_at: new Date(now).toISOString()
	});
	const embed = {
		embed_id: embedId,
		type: 'video',
		status: 'finished',
		content,
		text_preview: video.title || 'YouTube Video',
		createdAt: now,
		updatedAt: now
	};
	await embedStore.put(`embed:${embedId}`, embed, 'videos-video');
	return createEmbedReferenceBlock('video', embedId, url);
}

async function save(inspiration: DailyInspiration): Promise<string> {
	const chatId = crypto.randomUUID();
	const now = Date.now();
	let messageContent = inspiration.assistant_response ?? inspiration.phrase;
	if (inspiration.video) {
		const embedId = inspiration.embed_id || crypto.randomUUID();
		messageContent += `\n\n${await videoBlock(inspiration.video, embedId, now)}`;
	} else if (inspiration.wiki) {
		const page = inspiration.wiki.wiki_title || inspiration.wiki.title;
		messageContent += `\n\n[${inspiration.wiki.title || page}](wiki:${page})`;
	}
	await saveInspirationChat({
		inspiration,
		chatId,
		messageId: `${chatId.slice(-10)}-${crypto.randomUUID()}`,
		chatTitle: inspiration.title || inspiration.phrase,
		messageContent,
		reusedEmbedId: (inspiration.video && inspiration.embed_id) || null,
		followUpSuggestions: inspirationFollowUpSuggestions(inspiration),
		now: Math.floor(now / 1000)
	});
	return chatId;
}

const opening = new Map<string, Promise<string | null>>();

/**
 * "Show me": saves the idea as a chat and returns the chat's id, or the chat it already became.
 * Null when it failed; the reason is in `forYou.error`. Two quick taps make one chat.
 */
export function openForYou(sourceId: string): Promise<string | null> {
	const running = opening.get(sourceId);
	if (running) return running;
	const work = (async () => {
		try {
			const inspiration = get(dailyInspirationStore).inspirations.find((i) => i.inspiration_id === sourceId);
			if (!inspiration) throw new Error('it is no longer in the list');
			const before = inspiration.opened_chat_id;
			const chatId = before && (await chatDB.getChat(before)) ? before : await save(inspiration);
			forYou.openError = null;
			return chatId;
		} catch (error) {
			forYou.openError = reason('The idea could not be opened', error);
			return null;
		} finally {
			opening.delete(sourceId);
		}
	})();
	opening.set(sourceId, work);
	return work;
}
