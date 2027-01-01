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

/** Null when it cannot be read or has no name to show. */
export async function readFound(call: { app: string; skill: string }, id: string, chatId: string, signal: AbortSignal, locale?: string): Promise<StepFound | null> {
	const embed =
		(await resolveEmbed(id, { chatId, localOnly: true })) ??
		(await queued(() => resolveEmbedForOpen(id, { chatId }), signal));
	const content = embed && (await decodeToonContent(embed.content));
	const found = content && foundOf(call.app, call.skill, content, locale);
	return embed && found ? { ...found, embedId: opens(embed.type, content) ? id : undefined, type: embed.type } : null;
}
