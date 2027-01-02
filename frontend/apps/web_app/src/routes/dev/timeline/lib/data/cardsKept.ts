/**
 * Which cards need no new look. The timeline reads the stored chats again after every sync event;
 * with a thousand chats only the changed ones may cost anything.
 */
import type { Chat } from '@openmates/ui/src/types/chat';
import type { CardMeta } from '../core/types';

/** Everything of a stored chat that its card is made of. */
const FIELDS = [
	'title',
	'encrypted_title',
	'encrypted_icon',
	'encrypted_category',
	'encrypted_chat_key',
	'encrypted_card_meta',
	'encrypted_draft_md',
	'title_v',
	'messages_v',
	'draft_v',
	'created_at',
	'updated_at',
	'last_edited_overall_timestamp',
	'team_id'
] as const;

export interface Look {
	chat: Chat;
	title: string | null;
	icon?: string;
	category?: string;
	details?: CardMeta;
}

/**
 * True when nothing of the chat changed and its card was complete. What was missing is looked for
 * again (its key may be here now), and so is an open question (a message may have answered it).
 */
export function stillGood(kept: Look | undefined, chat: Chat): boolean {
	if (!kept?.title || kept.details?.question) return false;
	const [before, now] = [kept.chat, chat] as unknown as Record<string, unknown>[];
	if (now.encrypted_icon && !kept.icon) return false;
	if (now.encrypted_category && !kept.category) return false;
	if (now.encrypted_card_meta && !kept.details) return false;
	return FIELDS.every((field) => (before[field] ?? null) === (now[field] ?? null));
}

/** Runs `look` for all entries, a few at a time, and lets the page draw and react in between. */
export async function inSteps<T, R>(entries: T[], size: number, look: (entry: T) => Promise<R>): Promise<R[]> {
	const done: R[] = [];
	for (let i = 0; i < entries.length; i += size) {
		// A hidden page draws nothing, and its timers are slowed down to one a second.
		if (i > 0 && !globalThis.document?.hidden) await new Promise((resolve) => setTimeout(resolve, 0));
		done.push(...(await Promise.all(entries.slice(i, i + size).map(look))));
	}
	return done;
}
