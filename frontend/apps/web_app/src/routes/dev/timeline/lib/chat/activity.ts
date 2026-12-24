/**
 * What the assistant did for one answer, as one small line ("Used Web and Maps"): the apps
 * come from the embeds of the real answer, thinking from the stored message, and the words
 * from the current app's own summary (already translated). Nothing to tell gives no line.
 */
import { decodeToonContent, extractEmbedReferences, resolveEmbed } from '@openmates/ui/src/services/embedResolver';
import { loadSubChatPreviews } from '@openmates/ui/src/services/subChatPreviewService';
import { appSkillsStore } from '@openmates/ui/src/stores/appSkillsStore';
import { activitySummaryCandidates } from '@openmates/ui/src/utils/assistantActivitySummary';
import type { ThreadMessage } from './thread.svelte';

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** The answer's own words already say that there is something to tell; what exactly can come later. */
export const tellsSteps = (message: ThreadMessage): boolean =>
	message.thinking || extractEmbedReferences(message.content).some((ref) => isSkill(ref.type));

const isSkill = (type: string): boolean => /^app[-_]skill[-_]use$/.test(type);

/** Apps whose skills this answer used, in the order they appear. */
export async function appsUsed(message: ThreadMessage): Promise<string[]> {
	const ids: string[] = [];
	for (const ref of extractEmbedReferences(message.content)) {
		if (!isSkill(ref.type)) continue;
		const embed = await resolveEmbed(ref.embed_id);
		const content = embed ? await decodeToonContent(embed.content) : null;
		const app = content?.app_id;
		if (typeof app === 'string' && !ids.includes(app)) ids.push(app);
	}
	return ids;
}

function appName(id: string, t: Translate): string {
	const app = appSkillsStore.getApp(id);
	const key = app?.name_translation_key ?? '';
	const translated = key.includes('.') ? t(key) : '';
	if (translated && translated !== key && !translated.startsWith('[T:')) return translated;
	return app?.name || id.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

export function activityLine(apps: string[], thinking: boolean, t: Translate): string | null {
	if (apps.length === 0 && !thinking) return null;
	return activitySummaryCandidates(
		{
			apps: apps.map((id) => appName(id, t)),
			memories: [],
			focuses: [],
			thinking,
			usingApps: false,
			thinkingStreaming: false,
			activatingFocus: false,
			subChats: false,
			workingSubChats: false,
			active: false,
			cancelledFocus: false
		},
		t
	)[0];
}

export interface HelperChat {
	id: string;
	title: string;
}

/** The chats this chat started to get its work done. */
export async function helperChats(chatId: string): Promise<HelperChat[]> {
	const chats = await loadSubChatPreviews(chatId, { forceRefresh: true });
	return chats.map((c) => ({ id: c.chat_id, title: c.title || c.previewSummary || '' }));
}
