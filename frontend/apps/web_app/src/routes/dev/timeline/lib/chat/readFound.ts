/** Reads one found thing of a search by its id: from this device, else through the timeline's slow queue. */
import { hasFullscreenComponent, resolveRegistryKey } from '@openmates/ui/src/services/embedFullscreenResolver';
import { decodeToonContent, resolveEmbed, resolveEmbedForOpen } from '@openmates/ui/src/services/embedResolver';
import { queued } from '../data/chatContent';
import type { Content } from '../pictures/results/fields';
import { foundOf, type StepFound } from './stepFound';

/** Whether the app has a full view for it. */
export function opens(type: string, content: Content): boolean {
	const key = resolveRegistryKey(type, content);
	return !!key && hasFullscreenComponent(key);
}

/** What is stored under this id, and its kind; null when it cannot be read. */
export async function readStored(id: string, chatId: string, signal: AbortSignal): Promise<{ type: string; content: Content } | null> {
	const embed =
		(await resolveEmbed(id, { chatId, localOnly: true })) ??
		(await queued(() => resolveEmbedForOpen(id, { chatId }), signal));
	const content = embed && (await decodeToonContent(embed.content));
	return embed && content ? { type: embed.type, content } : null;
}

/** Null when it cannot be read or has no name to show. */
export async function readFound(call: { app: string; skill: string }, id: string, chatId: string, signal: AbortSignal, locale?: string): Promise<StepFound | null> {
	const stored = await readStored(id, chatId, signal);
	const found = stored && foundOf(call.app, call.skill, stored.content, locale);
	return stored && found ? { ...found, embedId: opens(stored.type, stored.content) ? id : undefined, type: stored.type } : null;
}
