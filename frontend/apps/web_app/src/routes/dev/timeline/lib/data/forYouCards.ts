/**
 * Cards of the "For you" section from the existing daily inspirations. Pure functions; loading
 * and opening are in `forYou.svelte.ts`. An inspiration only asks, so every card is an "Idea";
 * "Prepared" needs work that was really done, which nothing does yet.
 */
import type { DailyInspiration, DailyInspirationState } from '@openmates/ui/src/stores/dailyInspirationStore';
import type { CardPicture, TimelineCard } from '../core/types';
import { shorten } from '../pictures/answer/words';

/** The one choice of an idea: open it as a chat. Wording as in the design. */
export const SHOW_ME = { id: 'show', label: 'Show me', action: 'answer' } as const;

/** Turns a picture's own address into the one to load, so no outside server sees the user. */
type SafeUrl = (url: string) => string;
/** The picture of the article an idea is about, when the idea came without one. */
type FoundPicture = (idea: DailyInspiration) => string | undefined;

/** The idea's own picture, else its question drawn in large words. */
function pictureOf(inspiration: DailyInspiration, safeUrl: SafeUrl, found: FoundPicture): CardPicture | undefined {
	const video = inspiration.video?.thumbnail_url;
	const image = video || inspiration.wiki?.thumbnail_url || found(inspiration);
	if (image) return { kind: video ? 'video' : 'image', url: safeUrl(image) };
	const heading = shorten(inspiration.phrase, 80);
	return heading ? { kind: 'text', drawn: { layout: 'question', heading, tint: inspiration.inspiration_id } } : undefined;
}

function card(inspiration: DailyInspiration, safeUrl: SafeUrl, found: FoundPicture): TimelineCard {
	const title = inspiration.title?.trim() || inspiration.phrase;
	return {
		id: `you-${inspiration.inspiration_id}`,
		source: 'suggestion',
		state: 'for_you',
		forYouKind: 'idea',
		title,
		time: inspiration.generated_at * 1000,
		picture: pictureOf(inspiration, safeUrl, found),
		question: {
			heading: inspiration.phrase,
			text: inspiration.assistant_response?.trim() ?? '',
			choices: [{ ...SHOW_ME }]
		},
		sourceId: inspiration.inspiration_id
	};
}

/** False while the store holds nothing or only the app's built-in stand-ins. */
export const hasRealIdeas = (state: DailyInspirationState): boolean =>
	state.source === 'personalized' || state.source === 'public-daily';

/** Why the app shows none of the ideas the server sent; null when it sent none or they are fine. */
export function refusedIdeas(ideas: DailyInspiration[], language: string): string | null {
	const base = (l: string): string => l.toLowerCase().split('-')[0];
	const usable = ideas.filter((i) => i.content_type !== 'feature');
	return usable.some((i) => base(i.language ?? 'en') !== base(language)) ? 'the server sent them in another language' : null;
}

/**
 * The ideas in the order the service gives them. Left out: the app's built-in stand-ins (shown
 * by the current app until real ones arrive), feature tips, and ideas already opened, which are
 * chats on the timeline.
 */
export function forYouCards(state: DailyInspirationState, safeUrl: SafeUrl, found: FoundPicture): TimelineCard[] {
	if (!hasRealIdeas(state)) return [];
	return state.inspirations
		.filter((i) => (i.surface ?? 'chats') === 'chats' && !i.is_opened && (i.content_type === 'video' || i.content_type === 'wiki'))
		.map((i) => card(i, safeUrl, found));
}
