/**
 * What the morning and evening summary show (contract: data/myDays.svelte.ts): the account's real
 * chats that finished in the last night or day, the questions that are still open, and each chat's
 * own stored summary, decrypted on this device. Nothing is written for the summary or made up.
 */
import { chatDB } from '@repo/ui';
import { chatMetadataCache } from '@openmates/ui/src/services/chatMetadataCache';
import { nav } from '../core/nav.svelte';
import type { TimelineCard } from '../core/types';
import { timeline } from './cards.svelte';
import { daySpan, dueToday, finishedIn, nightSpan, type QuietTimes, type Span } from './myDaysTime';
import { USUAL_TIMES } from './usualHours';

/** The quiet hours as set ("07:30"), once their part is here; until then the usual hours. */
const parts = import.meta.glob<{ quietHours: { from: string; until: string } }>('./quietHours.svelte.ts', { eager: true });
const plain = (clock: string): string => clock.replace(/^0(?=\d:)/, '');
export function quietTimes(): QuietTimes {
	const set = parts['./quietHours.svelte.ts']?.quietHours;
	return set ? { start: plain(set.from), end: plain(set.until) } : USUAL_TIMES;
}

/** What comes next (workflows, tasks, reminders), once that part is here; until then nothing. */
const planned = import.meta.glob<{ nextUp: { cards: TimelineCard[]; error: string | null } }>('./next.svelte.ts', { eager: true });

class MyDays {
	/** Worked out again when the chats or the part of the day change. */
	#spans = $derived.by((): { night: Span; day: Span } => {
		void nav.dayPart;
		void timeline.all;
		const now = new Date();
		return { night: nightSpan(quietTimes(), now), day: daySpan(quietTimes(), now) };
	});
	/** Newest first. */
	morning = $derived(finishedIn(timeline.all, this.#spans.night));
	evening = $derived(finishedIn(timeline.all, this.#spans.day));
	/** The day the evening summary is about. */
	day = $derived(this.#spans.day.from);
	/** Planned for today, soonest first. */
	today = $derived.by(() => {
		void nav.dayPart;
		return dueToday(planned['./next.svelte.ts']?.nextUp.cards ?? [], new Date());
	});
	/** Names what could not be read for `today`; the rest still shows. */
	todayError = $derived(planned['./next.svelte.ts']?.nextUp.error ?? null);
	/** Chats with a stored question nobody has answered yet. */
	questions = $derived(timeline.all.filter((c) => c.state === 'needs_you' && !!c.question));
}
export const myDays = new MyDays();

class Texts {
	byId = $state.raw<ReadonlyMap<string, string>>(new Map());
	failed = $state(false);
}
/** The stored summaries of the chats, by card id; a chat without one has no entry. */
export const texts = new Texts();

/** The encrypted summary for which a chat's cached look was already dropped once. */
const refreshed = new Map<string, string>();

async function readSummary(chatId: string): Promise<string | undefined> {
	const chat = await chatDB.getChat(chatId);
	const stored = chat?.encrypted_chat_summary;
	if (!chat || !stored) return undefined;
	const first = await chatMetadataCache.getDecryptedMetadata(chat);
	if (first?.summary) return first.summary.trim();
	// A look cached before the summary came would hide it for minutes: dropped once, read again.
	if (first && refreshed.get(chatId) !== stored) {
		refreshed.set(chatId, stored);
		chatMetadataCache.invalidateChat(chatId);
	}
	return (await chatMetadataCache.getDecryptedMetadata(chat))?.summary?.trim() || undefined;
}

let latestRead = 0;
/** Reads the summaries of these chats; the newest call wins. */
export async function readTexts(cards: TimelineCard[]): Promise<void> {
	const read = ++latestRead;
	const results = await Promise.allSettled(cards.map((c) => readSummary(c.chatId ?? c.id)));
	if (read !== latestRead) return;
	const found = new Map<string, string>();
	let failed = false;
	results.forEach((result, i) => {
		if (result.status === 'rejected') {
			failed = true;
			console.error('[timeline/summary] a chat summary could not be read:', result.reason);
		} else if (result.value) found.set(cards[i].id, result.value);
	});
	texts.byId = found;
	texts.failed = failed;
}
